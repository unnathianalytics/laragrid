/**
 * Node harness: every value cell takes the cursor; only the Enter/Tab entry flow of an editable
 * grid skips locked cells. Drives the REAL StateStore, SelectionManager, KeyboardManager,
 * EditorManager, ClipboardManager, Announcer and the GridCore focus-out / fill-down helpers.
 *
 *   Readonly grid: a click, the arrows, Tab, End, Ctrl+A, row and column select all reach a
 *   computed ->html() cell and a readonly cell; copy and the announcer give its plain text.
 *   Editable grid: the first focus, Tab/Enter and auto-append follow the entry flow (they skip
 *   readonly, manual, formula and per-row locked cells); the arrows, Home/End and a click land
 *   on those cells; typing, paste and fill-down refuse them; Enter on them advances.
 *
 * Invoked by tests/Feature/Grid/FocusVectorsTest.php via Symfony Process (skipped when node
 * is unavailable) and runnable directly: `node tests/js/run-focus-vectors.mjs`.
 */
import { strict as assert } from 'node:assert';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const jsBase = resolve(here, '..', '..', 'resources', 'js');
const load = (rel) => import(pathToFileURL(resolve(jsBase, rel)).href);

const { default: StateStore } = await load('core/StateStore.js');
const { default: EventBus } = await load('core/EventBus.js');
const { default: GridCore } = await load('core/GridCore.js');
const { default: SelectionManager } = await load('selection/SelectionManager.js');
const { default: KeyboardManager } = await load('keyboard/KeyboardManager.js');
const { default: EditorManager } = await load('edit/EditorManager.js');
const { default: ClipboardManager } = await load('clipboard/ClipboardManager.js');
const { default: Announcer } = await load('a11y/Announcer.js');

// ---- Minimal DOM stand-ins -------------------------------------------------------------------

/** The grid root: owns focus for the KeyboardManager's ownsFocus() check. */
const root = {
    contains: (node) => node === root,
    focus() { globalThis.document.activeElement = root; },
};

/**
 * `document` for the code under test: the active element, and an inert <template> whose
 * content text is the markup with its tags removed (enough to prove an ->html() cell is read
 * through the plain-text helper, never as markup).
 */
globalThis.document = {
    activeElement: root,
    createElement(tag) {
        assert.equal(tag, 'template');
        const template = { content: { textContent: '' } };
        Object.defineProperty(template, 'innerHTML', {
            set(html) { template.content.textContent = String(html).replace(/<[^>]*>/g, ''); },
        });
        return template;
    },
};
globalThis.window = { addEventListener() {}, removeEventListener() {} };

/** A body cell the mouse can press: closest() walks cell → row like the real DOM. */
function cellTarget(rowKey, colKey) {
    const rowEl = { dataset: { k: rowKey } };
    const cell = {
        dataset: { c: colKey },
        closest: (selector) => (selector === '.lgrid-row' ? rowEl : null),
    };
    return {
        closest(selector) {
            if (selector === '.lgrid-cell') {
                return cell;
            }
            return null; // not a header cell, not an interactive control
        },
    };
}

function click(selection, rowKey, colKey, opts = {}) {
    selection.handlePointerDown({ target: cellTarget(rowKey, colKey), button: 0, shiftKey: false, ...opts });
    selection.endDrag();
}

function press(keyboard, key, opts = {}) {
    const event = {
        key,
        target: root,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        prevented: false,
        preventDefault() { this.prevented = true; },
        stopPropagation() {},
        ...opts,
    };
    keyboard.handleKeyDown(event);
    return event;
}

const at = (store) => (store.active ? `${store.active.rowKey}.${store.active.colKey}` : null);

const failures = [];
async function scenario(name, fn) {
    try {
        await fn();
        console.log(`  ok    ${name}`);
    } catch (error) {
        failures.push(`${name}: ${error.message}`);
        console.error(`  FAIL  ${name} — ${error.message}`);
    }
}

// ---- Readonly grid: the reported Portal Downloads shape ---------------------------------------

const READONLY_COLUMNS = [
    { key: '_serial', label: '#', visible: true, navigable: false, painter: 'serial', editable: false, focusMode: 'never' },
    { key: 'month', label: 'Month', visible: true, navigable: true, editable: true, focusMode: 'always' },
    { key: 'status', label: 'Status', visible: true, navigable: true, editable: false, focusMode: 'never', html: true },
    { key: 'saved', label: 'Saved on', visible: true, navigable: true, editable: true, focusMode: 'always' },
    { key: 'details', label: 'Details', visible: true, navigable: true, editable: false, focusMode: 'never', readonly: true },
];

function readonlyRig() {
    const bus = new EventBus();
    const store = new StateStore({ name: 'downloads', columns: READONLY_COLUMNS, layout: { keymap: 'entry' } }, bus);
    store.setRows([
        { _k: 'apr', _serial: 1, month: 'April 2026', status: '<span class="badge">Saved</span>', saved: '20 Oct 2026', details: 'B2B: Saved' },
        { _k: 'jan', _serial: 2, month: 'January 2027', status: '<span class="badge">Not yet available</span>', saved: '', details: 'B2B: Not downloaded' },
    ]);
    const selection = new SelectionManager(store, { root, body: { contains: () => true }, head: { contains: () => false } });
    const keyboard = new KeyboardManager(store, selection, { root }, {});
    const written = [];
    const clipboard = new ClipboardManager(store, {});
    clipboard.write = (text) => written.push(text);
    return { bus, store, selection, keyboard, clipboard, written };
}

await scenario('readonly: first focus lands on the first value cell', () => {
    const { store, selection } = readonlyRig();
    selection.ensureActive();
    assert.equal(at(store), 'apr.month');
});

await scenario('readonly: a click on the html status cell takes the cursor (not the row)', () => {
    const { store, selection } = readonlyRig();
    click(selection, 'jan', 'status');
    assert.equal(at(store), 'jan.status');
    assert.equal(store.selection.kind, 'cell');
    click(selection, 'jan', 'details');
    assert.equal(at(store), 'jan.details', 'a readonly cell takes the cursor too');
});

await scenario('readonly: a click on the serial gutter still selects the row', () => {
    const { store, selection } = readonlyRig();
    click(selection, 'jan', '_serial');
    assert.equal(store.selection.kind, 'row');
    assert.deepEqual([store.selection.c0, store.selection.c1], [1, 4], 'the row spans every value cell');
});

await scenario('readonly: arrows, Tab and End stop on locked cells', () => {
    const { store, selection, keyboard } = readonlyRig();
    selection.ensureActive();
    press(keyboard, 'ArrowRight');
    assert.equal(at(store), 'apr.status', 'ArrowRight');
    press(keyboard, 'ArrowLeft');
    press(keyboard, 'Tab');
    assert.equal(at(store), 'apr.status', 'Tab (a readonly grid has no entry flow)');
    press(keyboard, 'End');
    assert.equal(at(store), 'apr.details', 'End reaches the trailing readonly column');
    press(keyboard, 'Enter');
    assert.equal(at(store), 'jan.month', 'entry-keymap Enter wraps from the last value cell');
    press(keyboard, 'ArrowLeft');
    assert.equal(at(store), 'jan.month', 'ArrowLeft clamps before the serial gutter');
});

await scenario('readonly: Ctrl+A spans the trailing locked column; column select accepts it', () => {
    const { store, selection, keyboard } = readonlyRig();
    selection.ensureActive();
    press(keyboard, 'a', { ctrlKey: true });
    assert.equal(store.selection.kind, 'all');
    assert.deepEqual([store.selection.c0, store.selection.c1], [1, 4]);
    selection.selectColumn('status');
    assert.equal(store.selection.kind, 'col');
    assert.equal(store.selection.c0, 2);
    selection.selectColumn('_serial');
    assert.equal(store.selection.kind, 'col', 'the serial gutter is not column-selectable (unchanged)');
    assert.equal(store.selection.c0, 2);
});

await scenario('readonly: copy of the html cell gives its visible text', () => {
    const { selection, clipboard, written } = readonlyRig();
    click(selection, 'jan', 'status');
    clipboard.copy();
    assert.equal(written.pop(), 'Not yet available');
    click(selection, 'jan', 'details');
    clipboard.copy();
    assert.equal(written.pop(), 'B2B: Not downloaded');
});

await scenario('readonly: Tab leaves the grid only from the last value cell', () => {
    const { store, selection } = readonlyRig();
    const last = () => GridCore.prototype.isAtLastNavigableCell.call({ store });
    click(selection, 'jan', 'saved');
    assert.equal(last(), false);
    click(selection, 'jan', 'details');
    assert.equal(last(), true);
});

await scenario('readonly: the announcer reads the html cell as plain text', async () => {
    const { bus, store, selection } = readonlyRig();
    const region = { textContent: '' };
    const announcer = new Announcer(store, bus, region);
    click(selection, 'jan', 'status');
    await new Promise((done) => setTimeout(done, 160));
    announcer.destroy();
    assert.equal(region.textContent, 'Status, row 2, Not yet available');
});

// ---- Editable grid: the voucher-line shape --------------------------------------------------

const EDITABLE_COLUMNS = [
    { key: '_serial', label: '#', visible: true, navigable: false, painter: 'serial', editable: false, focusMode: 'never' },
    // A readonly code that is (oddly) required: the cursor may rest on it, Enter never blocks there.
    { key: 'code', label: 'Code', visible: true, navigable: true, editable: false, readonly: true, required: true, focusMode: 'never' },
    { key: 'item', label: 'Item', visible: true, navigable: true, editable: true, writable: true, focusMode: 'always', editor: 'text', parse: { kind: 'string' } },
    { key: 'acct', label: 'Account', visible: true, navigable: true, editable: true, writable: true, focusMode: 'manual', editor: 'text', parse: { kind: 'string' } },
    { key: 'qty', label: 'Qty', visible: true, navigable: true, editable: true, writable: true, focusMode: 'always', editor: 'text', parse: { kind: 'int' } },
    { key: 'cr', label: 'Credit', visible: true, navigable: true, editable: true, writable: true, focusMode: 'always', editor: 'text', parse: { kind: 'string' }, lockedWhen: { column: 'dc', in: ['D'] } },
    { key: 'amount', label: 'Amount', visible: true, navigable: true, editable: false, writable: false, focusMode: 'never', parse: { kind: 'decimal' } },
    { key: 'badge', label: 'Badge', visible: true, navigable: true, editable: false, writable: false, focusMode: 'never', html: true },
];

function editableRig({ autoAppend = true, columns = EDITABLE_COLUMNS } = {}) {
    const bus = new EventBus();
    const store = new StateStore({
        name: 'lines',
        columns,
        layout: { editable: true, keymap: 'entry', autoAppend },
    }, bus);
    store.setRows([
        { _k: 'r0', dc: 'D', code: '', item: 'Pen', acct: 'Cash', qty: 2, cr: '', amount: '20.00', badge: '<b>OK</b>' },
        { _k: 'r1', dc: 'C', code: 'X1', item: 'Ink', acct: 'Cash', qty: 1, cr: '5', amount: '5.00', badge: '<b>Low</b>' },
    ]);
    const selection = new SelectionManager(store, { root, body: { contains: () => true }, head: { contains: () => false } });
    const cellElCalls = [];
    const renderer = { cellElFor: (rowKey, colKey) => { cellElCalls.push(`${rowKey}.${colKey}`); return null; } };
    const enqueued = [];
    const sync = { enqueue: (op) => enqueued.push(op), enqueueBatch: (items) => enqueued.push(...items.map((i) => i.op)) };
    const editor = new EditorManager(store, renderer, selection, sync, {}, bus, { root, editor: {} });
    const blocked = [];
    const keyboard = new KeyboardManager(store, selection, { root }, {
        editor,
        onRequiredBlock: (addr) => blocked.push(`${addr.rowKey}.${addr.colKey}`),
    });
    const announced = [];
    const written = [];
    const clipboard = new ClipboardManager(store, { announce: (m) => announced.push(m) });
    clipboard.write = (text) => written.push(text);
    return { bus, store, selection, keyboard, editor, clipboard, sync, enqueued, cellElCalls, blocked, announced, written };
}

await scenario('editable: first focus lands on the first ENTRY cell, past the readonly code', () => {
    const { store, selection } = editableRig();
    selection.ensureActive();
    assert.equal(at(store), 'r0.item');
});

await scenario('editable: Tab / Enter skip manual, per-row locked, formula and html cells', () => {
    const { store, selection, keyboard } = editableRig();
    selection.ensureActive();
    press(keyboard, 'Tab');
    assert.equal(at(store), 'r0.qty', 'Tab skips the manual Account');
    press(keyboard, 'Tab');
    assert.equal(at(store), 'r1.item', 'Tab skips the locked Credit (dc=D), Amount and Badge, then wraps');
    press(keyboard, 'Tab', { shiftKey: true });
    assert.equal(at(store), 'r0.qty', 'Shift+Tab wraps back over the same cells');
    press(keyboard, 'Enter');
    assert.equal(at(store), 'r1.item', 'Enter on a filled cell follows the same entry flow');
});

await scenario('editable: arrows and Home/End land on every value cell', () => {
    const { store, selection, keyboard } = editableRig();
    selection.ensureActive();
    const seen = [];
    for (let i = 0; i < 6; i++) {
        press(keyboard, 'ArrowRight');
        seen.push(store.active.colKey);
    }
    assert.deepEqual(seen, ['acct', 'qty', 'cr', 'amount', 'badge', 'badge']);
    press(keyboard, 'Home');
    assert.equal(at(store), 'r0.code', 'Home reaches the leading readonly column');
    press(keyboard, 'ArrowLeft');
    assert.equal(at(store), 'r0.code', 'but never the serial gutter');
    press(keyboard, 'End');
    assert.equal(at(store), 'r0.badge');
});

await scenario('editable: a click lands on formula, readonly and manual cells', () => {
    const { store, selection } = editableRig();
    for (const colKey of ['amount', 'code', 'acct', 'cr']) {
        click(selection, 'r0', colKey);
        assert.equal(at(store), `r0.${colKey}`);
    }
    click(selection, 'r0', '_serial');
    assert.equal(store.selection.kind, 'row');
});

await scenario('editable: typing on a locked cell opens no editor', () => {
    const { store, selection, keyboard, editor, cellElCalls } = editableRig();
    click(selection, 'r0', 'amount');
    const event = press(keyboard, '7');
    assert.equal(event.prevented, true, 'the key is consumed, not typed into the page');
    assert.equal(editor.isEditing(), false);
    assert.deepEqual(cellElCalls, [], 'refused before any editor is built');
    click(selection, 'r0', 'cr');
    press(keyboard, '7');
    assert.deepEqual(cellElCalls, [], 'a per-row locked cell refuses too');
    click(selection, 'r0', 'qty');
    press(keyboard, '7');
    assert.deepEqual(cellElCalls, ['r0.qty'], 'sanity: an editable cell does reach the editor');
    assert.equal(at(store), 'r0.qty');
});

await scenario('editable: Enter on a locked cell advances (a required readonly cell never blocks)', () => {
    const { store, selection, keyboard, blocked } = editableRig();
    click(selection, 'r0', 'code');
    press(keyboard, 'Enter');
    assert.deepEqual(blocked, []);
    assert.equal(at(store), 'r0.item');
    click(selection, 'r0', 'amount');
    press(keyboard, 'Enter');
    assert.equal(at(store), 'r1.item', 'from the formula cell to the next row\'s first entry cell');
});

await scenario('editable: Enter past the last row\'s entry cells appends and lands on the first entry cell', () => {
    const { store, selection, keyboard, enqueued } = editableRig();
    click(selection, 'r1', 'badge');
    press(keyboard, 'Enter');
    assert.equal(store.rowCount(), 3, 'a new row was appended');
    assert.equal(enqueued.at(-1).t, 'insert');
    assert.equal(store.active.colKey, 'item', 'the new row starts on Item, not on the readonly Code');
});

await scenario('editable: paste anchored on a locked cell is refused', () => {
    const { selection, clipboard, announced } = editableRig();
    const pasted = [];
    const ctx = {
        editor: { pasteCell: (rowKey, colKey) => { pasted.push(`${rowKey}.${colKey}`); return { ok: true, op: { t: 'set' }, cells: [] }; } },
        sync: { enqueueBatch() {} },
        popup: null,
    };
    click(selection, 'r0', 'amount');
    clipboard.paste('9', ctx);
    assert.deepEqual(pasted, []);
    assert.equal(announced.pop(), 'This cell is read-only.');
    click(selection, 'r0', 'qty');
    clipboard.paste('9', ctx);
    assert.deepEqual(pasted, ['r0.qty'], 'sanity: an editable anchor pastes');
});

await scenario('editable: fill-down on a locked column is refused', () => {
    const { store, selection, keyboard } = editableRig();
    const messages = [];
    const calls = [];
    const core = {
        store: {
            selection: null,
            active: null,
            columnByKey: (key) => store.columnByKey(key),
            rowIndexOf: (key) => store.rowIndexOf(key),
            rowAt: (i) => store.rowAt(i),
            fillDown: (colKey, rowKeys) => { calls.push(colKey); return store.fillDown(colKey, rowKeys); },
            nextSeq: () => store.nextSeq(),
        },
        sync: { enqueue: (op) => calls.push(op.t) },
        announcer: { message: (m) => messages.push(m) },
    };
    click(selection, 'r0', 'amount');
    press(keyboard, 'ArrowDown', { shiftKey: true });
    core.store.selection = store.selection;
    core.store.active = store.active;
    GridCore.prototype.rowFillDown.call(core);
    assert.deepEqual(calls, [], 'no client write and no op');
    assert.deepEqual(messages, ['This cell is read-only.']);

    click(selection, 'r0', 'qty');
    press(keyboard, 'ArrowDown', { shiftKey: true });
    core.store.selection = store.selection;
    core.store.active = store.active;
    GridCore.prototype.rowFillDown.call(core);
    assert.deepEqual(calls, ['qty', 'fill'], 'sanity: an editable column fills');
});

await scenario('editable: copy of an html cell gives its text, not its markup', () => {
    const { selection, clipboard, written } = editableRig();
    click(selection, 'r1', 'badge');
    clipboard.copy();
    assert.equal(written.pop(), 'Low');
    click(selection, 'r1', 'amount');
    clipboard.copy();
    assert.equal(written.pop(), '5.00', 'a non-html locked cell keeps its edit text');
});

await scenario('editable: focus-out Tab fires from the last ENTRY cell or a locked cell after it', () => {
    const { store, selection } = editableRig();
    const last = () => GridCore.prototype.isAtLastNavigableCell.call({ store });
    click(selection, 'r1', 'qty');
    assert.equal(last(), false);
    click(selection, 'r1', 'cr');
    assert.equal(last(), true, 'Credit is the last entry column');
    click(selection, 'r1', 'badge');
    assert.equal(last(), true, 'a trailing locked cell leaves the grid on Tab too');
    click(selection, 'r0', 'badge');
    assert.equal(last(), false, 'not on an earlier row');
});

await scenario('editable: a grid with no entry column still moves on Tab', () => {
    const columns = EDITABLE_COLUMNS.map((c) => (c.navigable === false ? c : { ...c, editable: false, focusMode: 'never' }));
    const { store, selection, keyboard } = editableRig({ columns });
    selection.ensureActive();
    assert.equal(at(store), 'r0.code', 'lands on the first value cell');
    press(keyboard, 'Tab');
    assert.equal(at(store), 'r0.item');
});

await scenario('editable: a reseed that drops the active row lands on the first entry cell', () => {
    const { store, selection } = editableRig();
    click(selection, 'r1', 'amount');
    store.reseed([{ _k: 'n0', dc: 'C', code: 'Z', item: '', qty: '', cr: '', amount: '', badge: '' }]);
    assert.equal(at(store), 'n0.item');
});

if (failures.length > 0) {
    console.error(`\nfocus vectors: ${failures.length} scenario(s) FAILED`);
    process.exit(1);
}
console.log('focus vectors OK');
process.exit(0);
