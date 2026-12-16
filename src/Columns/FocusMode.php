<?php

declare(strict_types=1);

namespace LaraGrid\Columns;

/**
 * What: How the Enter/Tab entry flow of an editable grid treats a column, mirroring ERP/voucher
 *       entry field behaviors (e.g. Busy Accounting):
 *       - Always (Variable): Enter / Tab stop on the cell. Default.
 *       - Manual (Semi-Variable): Enter / Tab skip the cell; it stays editable.
 *       - Never (Fixed): Enter / Tab skip the cell; it is read-only.
 *
 * Why:  The entry flow walks only the cells an operator types into. It is separate from cursor
 *       placement: in every mode the mouse, the arrow keys, Home/End, selection and copy can
 *       still put the cursor on the cell (Column::isNavigable()), so a locked cell can be read
 *       and copied.
 *
 * When: Serialized as each column's `focusMode`; the client entry mask reads it.
 */
enum FocusMode: string
{
    case Always = 'always';
    case Manual = 'manual';
    case Never = 'never';
}
