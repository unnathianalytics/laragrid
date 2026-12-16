<?php

declare(strict_types=1);

namespace Tests\Feature\Grid;

use LaraGrid\Columns\ComputedColumn;
use LaraGrid\Columns\DateColumn;
use LaraGrid\Columns\DecimalColumn;
use LaraGrid\Columns\FocusMode;
use LaraGrid\Columns\FormulaColumn;
use LaraGrid\Columns\HiddenColumn;
use LaraGrid\Columns\ReadonlyColumn;
use LaraGrid\Columns\SelectColumn;
use LaraGrid\Columns\SerialColumn;
use LaraGrid\Columns\TextColumn;
use LaraGrid\Grid;
use LaraGrid\Tests\TestCase;

final class FocusModeTest extends TestCase
{
    public function test_default_focus_mode_is_always_for_editable_columns(): void
    {
        $col = TextColumn::make('name');

        $this->assertSame(FocusMode::Always, $col->getFocusMode());
        $this->assertTrue($col->isNavigable());

        $serialized = $col->toArray();
        $this->assertSame('always', $serialized['focusMode']);
        $this->assertTrue($serialized['navigable']);
    }

    /**
     * A readonly cell leaves the Enter/Tab entry flow (focusMode never) but stays a cursor
     * target (navigable), so the mouse and the arrows can land on it to read and copy it.
     */
    public function test_readonly_column_defaults_to_focus_mode_never_and_stays_navigable(): void
    {
        $readonlyCol = ReadonlyColumn::make('created_at');

        $this->assertSame(FocusMode::Never, $readonlyCol->getFocusMode());
        $this->assertTrue($readonlyCol->isNavigable());

        $serialized = $readonlyCol->toArray();
        $this->assertSame('never', $serialized['focusMode']);
        $this->assertTrue($serialized['navigable']);

        $textCol = TextColumn::make('vch_date')->readonly();
        $this->assertSame(FocusMode::Never, $textCol->getFocusMode());
        $this->assertTrue($textCol->isNavigable());
    }

    public function test_focus_mode_manual_configuration_and_serialization(): void
    {
        $col = DecimalColumn::make('qty')
            ->label('Quantity')
            ->focusMode(FocusMode::Manual, default: 1);

        $this->assertSame(FocusMode::Manual, $col->getFocusMode());
        $this->assertTrue($col->isNavigable());
        $this->assertSame(1, $col->getDefaultValue());
        $this->assertSame(1, $col->resolveDefaultValue());

        $serialized = $col->toArray();
        $this->assertSame('manual', $serialized['focusMode']);
        $this->assertTrue($serialized['navigable']);
        $this->assertSame(1, $serialized['default']);
    }

    /**
     * Computed and formula cells have no editor: Enter/Tab skip them, the cursor still lands.
     * This is the reported case — an ->html() status badge that a click or an arrow could not
     * reach before.
     */
    public function test_computed_and_formula_columns_leave_the_entry_flow_but_take_the_cursor(): void
    {
        $columns = [
            ComputedColumn::make('status')->html()->state(fn (array $row): string => '<span>Saved</span>'),
            FormulaColumn::make('amount')->formula('qty * rate'),
        ];

        foreach ($columns as $column) {
            $serialized = $column->toArray();

            $this->assertSame('never', $serialized['focusMode'], $column->key);
            $this->assertTrue($serialized['navigable'], $column->key);
            $this->assertFalse($serialized['editable'], $column->key);
        }
    }

    /** The chrome columns hold no value of their own: they never take the cursor. */
    public function test_serial_and_hidden_columns_are_not_navigable(): void
    {
        $this->assertFalse(SerialColumn::make()->toArray()['navigable']);
        $this->assertFalse(HiddenColumn::make('account_id')->toArray()['navigable']);
    }

    public function test_default_value_accepts_closure_callback(): void
    {
        $col = DateColumn::make('date')
            ->focusMode(FocusMode::Never)
            ->default(fn () => '2026-08-03');

        $this->assertSame(FocusMode::Never, $col->getFocusMode());
        $this->assertSame('2026-08-03', $col->resolveDefaultValue());

        $serialized = $col->toArray();
        $this->assertSame('never', $serialized['focusMode']);
        $this->assertSame('2026-08-03', $serialized['default']);
    }

    public function test_grid_make_new_row_populates_column_default_values(): void
    {
        $grid = Grid::make('test_grid')
            ->columns([
                DateColumn::make('date')->focusMode(FocusMode::Never, default: '2026-08-03'),
                SelectColumn::make('sale_type')->focusMode(FocusMode::Manual, default: 'L/GST-TaxIncl.'),
                TextColumn::make('party')->focusMode(FocusMode::Always, default: fn () => 'Cash'),
                DecimalColumn::make('qty')->focusMode(FocusMode::Manual, default: 1),
            ])
            ->editable()
            ->rowsFrom('lines')
            ->authorize(fn () => true);

        $row = $grid->makeNewRow('row_1');

        $this->assertSame('row_1', $row['_k']);
        $this->assertSame('2026-08-03', $row['date']);
        $this->assertSame('L/GST-TaxIncl.', $row['sale_type']);
        $this->assertSame('Cash', $row['party']);
        $this->assertSame(1, $row['qty']);
    }

    public function test_grid_new_row_using_overrides_column_defaults(): void
    {
        $grid = Grid::make('test_grid')
            ->columns([
                SelectColumn::make('sale_type')->focusMode(FocusMode::Manual, default: 'L/GST-TaxIncl.'),
                DecimalColumn::make('qty')->focusMode(FocusMode::Manual, default: 1),
            ])
            ->editable()
            ->newRowUsing(fn () => ['qty' => 5])
            ->rowsFrom('lines')
            ->authorize(fn () => true);

        $row = $grid->makeNewRow('row_2');

        $this->assertSame('L/GST-TaxIncl.', $row['sale_type']);
        $this->assertSame(5, $row['qty']);
    }
}
