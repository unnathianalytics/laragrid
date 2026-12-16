/**
 * What: The selection/navigation COMMAND surface. It interprets high-level intents (move, extend,
 *       select row/column/all, collapse, click, shift-click) into concrete active-cell + selection
 *       mutations on the StateStore, doing the index arithmetic through util/geometry against the
 *       store's mask for the intent (maskFor: the focus mask — every value cell, locked or not —
 *       except the Enter/Tab wrap of an editable grid, which follows the entry mask). It also
 *       owns the delegated `pointerdown` on the grid root for mouse selection (cell click,
 *       shift-click range, header→column, gutter→row).
 * Why:  Plan §2.4/D7: the StateStore is the single mutable state and only emits changes; the
 *       manager decides WHAT to set so KeyboardManager and the mouse both funnel through one
 *       place. Keeping the geometry in util/geometry (vector-tested) means this file is pure
 *       orchestration — no boundary/skip math inline.
 * When: Constructed by GridCore; KeyboardManager calls its move/extend/select methods; the root
 *       pointerdown listener it installs handles mouse selection.
 */
import { resolveMove, firstNavigable, lastNavigable } from '../util/geometry.js';

export default class SelectionManager {
    /**
     * @param {import('../core/StateStore').default} store
     * @param {{root: HTMLElement, scroll: HTMLElement, body: HTMLElement, head: HTMLElement}} refs
     */
    constructor(store, refs) {
        this.store = store;
        this.refs = refs;
        this.onPointerDown = this.handlePointerDown.bind(this);

        // Drag-to-extend session state (Excel parity): window listeners exist only while
        // a main-button press that started on a body cell is being dragged.
        this.onDragMove = this.handleDragMove.bind(this);
        this.onDragEnd = this.endDrag.bind(this);
        this.dragActive = false;
        this.dragRaf = null;
        this.dragPoint = null;
    }

    /** Install the delegated mouse-selection listener. */
    init() {
        this.refs.root.addEventListener('pointerdown', this.onPointerDown);
    }

    destroy() {
        this.refs.root.removeEventListener('pointerdown', this.onPointerDown);
        this.endDrag();
    }

    // ---- Active-cell bootstrap -----------------------------------------------------------

    /** True once an active cell exists. */
    hasActive() {
        return !!this.store.active;
    }

    /**
     * Ensure there is an active cell — used when the grid first gains focus with no selection.
     * Lands on the first row's landing cell: the first entry cell of an editable grid, the first
     * value cell of a readonly grid (StateStore.landingColIndex).
     */
    ensureActive() {
        if (this.store.active) {
            return;
        }
        const col = this.store.landingColIndex();
        if (col < 0 || this.store.rowCount() === 0) {
            return;
        }
        const addr = this.store.addressAt(0, col);
        if (addr) {
            this.store.setActive(addr);
        }
    }

    // ---- Keyboard-driven commands --------------------------------------------------------

    /**
     * Intents whose landing must HOP OVER per-row locked cells (lockedWhen): the serpentine
     * entry flow only (Tab / Enter). Arrow, jump and paging intents may land on a locked cell —
     * it is inert (no editor), not invisible, so arrows/clicks can inspect and copy it.
     * @type {Set<string>}
     */
    static LOCK_SKIPPING_INTENTS = new Set(['nextWrap', 'prevWrap']);

    /**
     * Move the active cell by a geometry intent, collapsing any range to the new single cell.
     * Wrap intents re-resolve past locked landings (the D/C-gated amount cell is never a
     * serpentine stop), staying put when no unlocked landing exists.
     * @param {string} intent
     * @returns {'next'|'prev'|null} a boundary-escape signal (Tab/Enter off the grid edge), else null
     */
    move(intent) {
        this.ensureActive();
        if (!this.store.active) {
            return null;
        }
        let next = this.resolve(intent);
        if (SelectionManager.LOCK_SKIPPING_INTENTS.has(intent)) {
            next = this.skipLocked(intent, next);
            if (!next) {
                return null; // pinned at a boundary behind locked cells — stay put
            }
        }
        if (next.escape) {
            return next.escape;
        }
        const addr = this.store.addressAt(next.row, next.col);
        if (addr) {
            this.store.setActive(addr);
        }
        return null;
    }

    /**
     * Re-resolve a movement past locked landings: while the landing cell is locked for its row,
     * step again with the same intent FROM the landing. Terminates on an unlocked cell, a
     * boundary escape, or no progress (returns null — the caller should not move at all rather
     * than park the operator on an untypable cell).
     *
     * @param {string} intent
     * @param {{row: number, col: number, escape?: string}} next the first resolved landing
     * @returns {{row: number, col: number, escape?: string}|null}
     */
    skipLocked(intent, next) {
        let guard = this.store.rowCount() * this.store.visibleColumns().length + 1;
        let landing = next;
        while (guard-- > 0) {
            if (landing.escape) {
                return landing;
            }
            const row = this.store.rowAt(landing.row);
            const column = this.store.columnAt(landing.col);
            if (!row || !column || !this.store.cellLocked(row, column)) {
                return landing;
            }
            const following = this.resolveFrom(intent, landing.row, landing.col);
            if (!following.escape && following.row === landing.row && following.col === landing.col) {
                return null; // blocked at the edge on a locked cell
            }
            landing = following;
        }
        return landing;
    }

    /**
     * Extend the selection to a new active cell (Shift+arrows) — anchor stays put.
     * @param {string} intent
     */
    extend(intent) {
        this.ensureActive();
        if (!this.store.active) {
            return;
        }
        const next = this.resolve(intent);
        // Extension ignores boundary-escape: it just clamps (Shift+Right at the edge stays put).
        const addr = this.store.addressAt(next.row, next.col);
        if (addr) {
            this.store.setActive(addr, { keepAnchor: true, kind: 'range' });
        }
    }

    /** Resolve a geometry intent from the current active cell. */
    resolve(intent) {
        const { row, col } = this.store.indexOf(this.store.active);
        return this.resolveFrom(intent, row, col);
    }

    /** Resolve a geometry intent from an explicit position (the lock-skip re-resolve seam). */
    resolveFrom(intent, row, col) {
        return resolveMove({
            intent,
            row,
            col,
            rowCount: this.store.rowCount(),
            mask: this.store.maskFor(intent),
            // Only the page intents read it, and measuring it costs two getComputedStyle
            // calls plus a clientHeight read — not something every arrow key should pay.
            page: intent === 'pageUp' || intent === 'pageDown' ? this.pageSize() : 0,
        });
    }

    /** Rows per PgUp/PgDn — the visible row count in the scroll viewport (min 1). */
    pageSize() {
        const scroll = this.refs.scroll;
        const rowH = scroll
            ? parseFloat(getComputedStyle(this.refs.root).getPropertyValue('--lgrid-row-h')) || 0
            : 0;
        // --lgrid-row-h is in rem; convert via root font-size. Fall back to a sane page.
        const px = rowH * (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16);
        if (scroll && px > 0) {
            return Math.max(1, Math.floor(scroll.clientHeight / px) - 1);
        }
        return 20;
    }

    /** Select every value cell (Ctrl+A), locked ones included. Active stays where it is (or first cell). */
    selectAll() {
        this.ensureActive();
        const mask = this.store.focusMask();
        const c0 = firstNavigable(mask);
        const c1 = lastNavigable(mask);
        const lastRow = Math.max(0, this.store.rowCount() - 1);
        if (c0 < 0 || this.store.rowCount() === 0) {
            return;
        }
        const anchor = this.store.addressAt(0, c0);
        const active = this.store.active || anchor;
        this.store.setSelectionRect({ r0: 0, r1: lastRow, c0, c1 }, 'all', active, anchor);
    }

    /** Collapse a range back to the single active cell (Esc). */
    collapse() {
        this.store.collapseSelection();
    }

    // ---- Mouse selection -----------------------------------------------------------------

    /**
     * Delegated pointerdown: a body cell click sets/【shift-】extends the active cell; a header
     * cell click selects the whole column; a serial-gutter cell click selects the whole row.
     */
    handlePointerDown(e) {
        // Header cell → column selection.
        const headCell = e.target.closest('.lgrid-headcell');
        if (headCell && this.refs.head.contains(headCell)) {
            const colKey = this.columnKeyFromHeadCell(headCell);
            if (colKey) {
                this.selectColumn(colKey);
            }
            return;
        }

        const cell = e.target.closest('.lgrid-cell');
        if (!cell || !this.refs.body.contains(cell)) {
            return;
        }
        const rowEl = cell.closest('.lgrid-row');
        if (!rowEl) {
            return;
        }
        const rowKey = rowEl.dataset.k;
        const colKey = cell.dataset.c;
        const column = this.store.visibleColumns().find((c) => c.key === colKey);

        // A click on a rendered cell must return keyboard ownership to the grid. Browsers do
        // not consistently focus a tabindex parent when its non-focusable child is clicked;
        // without this, clicking back into a grid after focusing another control updates the
        // active cell visually but leaves F-keys routed to the old control.
        const isInteractive = e.target && e.target.closest && e.target.closest('.lgrid-action, button, a, select, input');
        if (!isInteractive) {
            this.refs.root.focus({ preventScroll: true });
        }

        // Serial gutter / chrome cells (non-navigable) → row selection. Every value cell — locked
        // or not — takes the cursor, so it can be read and copied.
        if (!column || column.navigable === false) {
            this.selectRow(rowKey);
            return;
        }

        const addr = { rowKey, colKey };
        if (e.shiftKey && this.store.active) {
            // Extend the current selection to the clicked cell.
            this.store.setActive(addr, { keepAnchor: true, kind: 'range' });
        } else {
            this.store.setActive(addr);
        }

        // Drag-to-extend (Excel parity): from this press, moving the pointer over other
        // body cells grows the range live — head+rows are user-select:none so the native
        // text selection that used to win this gesture never engages. Main button only;
        // a Shift+click keeps its one-shot extend AND can continue as a drag from the
        // same anchor. Skip drag when pressing interactive buttons/actions inside a cell.
        if (e.button === 0 && !isInteractive) {
            this.beginDrag();
        }
    }

    /** Arm the window-level drag listeners for the duration of one press. */
    beginDrag() {
        if (this.dragActive) {
            return;
        }
        this.dragActive = true;
        window.addEventListener('pointermove', this.onDragMove);
        window.addEventListener('pointerup', this.onDragEnd);
    }

    /**
     * rAF-throttled drag step: extend the range to the body cell under the pointer.
     * elementFromPoint (not e.target) so the gesture survives leaving the grid and
     * re-entering; gutter/serial (non-navigable) cells are ignored rather than clamped.
     */
    handleDragMove(e) {
        this.dragPoint = { x: e.clientX, y: e.clientY };
        if (this.dragRaf !== null) {
            return;
        }
        this.dragRaf = requestAnimationFrame(() => {
            this.dragRaf = null;
            if (!this.dragActive || !this.dragPoint) {
                return;
            }
            const at = document.elementFromPoint(this.dragPoint.x, this.dragPoint.y);
            const cell = at && at.closest ? at.closest('.lgrid-cell') : null;
            if (!cell || !this.refs.body.contains(cell)) {
                return;
            }
            const rowEl = cell.closest('.lgrid-row');
            const rowKey = rowEl ? rowEl.dataset.k : null;
            const colKey = cell.dataset.c;
            const column = this.store.visibleColumns().find((c) => c.key === colKey);
            if (!rowKey || !column || column.navigable === false) {
                return;
            }
            const active = this.store.active;
            if (active && active.rowKey === rowKey && active.colKey === colKey) {
                return;
            }
            this.store.setActive({ rowKey, colKey }, { keepAnchor: true, kind: 'range' });
        });
    }

    /** Disarm the drag session (pointerup / destroy). */
    endDrag() {
        this.dragActive = false;
        if (this.dragRaf !== null) {
            cancelAnimationFrame(this.dragRaf);
            this.dragRaf = null;
        }
        window.removeEventListener('pointermove', this.onDragMove);
        window.removeEventListener('pointerup', this.onDragEnd);
    }

    /** The column key a header cell represents (by its position among header cells). */
    columnKeyFromHeadCell(headCell) {
        const cells = Array.from(this.refs.head.querySelectorAll('.lgrid-headcell'));
        const pos = cells.indexOf(headCell);
        // Header cells are the column headers in visible order (group labels use .lgrid-headgroup).
        const column = this.store.visibleColumns()[pos];
        return column ? column.key : null;
    }

    /** Select an entire row (all value cells of that row, locked ones included). */
    selectRow(rowKey) {
        const row = this.store.rowIndexOf(rowKey);
        const mask = this.store.focusMask();
        const c0 = firstNavigable(mask);
        const c1 = lastNavigable(mask);
        if (row < 0 || c0 < 0) {
            return;
        }
        const anchor = this.store.addressAt(row, c0);
        const active = this.store.addressAt(row, c0);
        this.store.setSelectionRect({ r0: row, r1: row, c0, c1 }, 'row', active, anchor);
    }

    /** Select an entire column (all rows of that column). */
    selectColumn(colKey) {
        const col = this.store.colIndexOf(colKey);
        const mask = this.store.focusMask();
        if (col < 0 || !mask[col]) {
            return; // chrome columns (serial gutter) aren't column-selectable; locked value columns are
        }
        const lastRow = Math.max(0, this.store.rowCount() - 1);
        if (this.store.rowCount() === 0) {
            return;
        }
        const anchor = this.store.addressAt(0, col);
        const active = this.store.addressAt(0, col);
        this.store.setSelectionRect({ r0: 0, r1: lastRow, c0: col, c1: col }, 'col', active, anchor);
    }
}
