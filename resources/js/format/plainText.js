/**
 * What: The plain text a reader sees in a painted cell: the formatted display value, with an
 *       `->html()` column's markup reduced to its visible text.
 * Why:  Copy (TSV) and the screen-reader announcement must carry what the cell shows, never its
 *       backing HTML fragment (a status badge is "Saved", not `<span class=…>Saved</span>`).
 *       Collapsing whitespace also keeps indentation or newlines inside a fragment from being
 *       read by Excel as extra TSV rows or columns.
 * When: ClipboardManager (copy) and Announcer (the active-cell announcement).
 */
import { formatValue } from './formatters.js';

/**
 * The visible text of an HTML fragment, whitespace collapsed. Parsed through an inert
 * <template>, so no script runs and no resource loads.
 * @param {*} html
 * @returns {string}
 */
export function htmlPlainText(html) {
    const template = document.createElement('template');
    template.innerHTML = String(html == null ? '' : html);
    return (template.content.textContent || '').replace(/\s+/g, ' ').trim();
}

/**
 * The display text of one cell value: formatted by the column's format tag, and reduced to plain
 * text when the column paints HTML.
 * @param {object} column the column config
 * @param {*} value the cell's model value
 * @returns {string}
 */
export function displayTextFor(column, value) {
    const display = formatValue(column && column.format, value);
    return column && column.html ? htmlPlainText(display) : display;
}
