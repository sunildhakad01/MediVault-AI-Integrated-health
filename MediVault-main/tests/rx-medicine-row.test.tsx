import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MedicineRow } from '../components/doctor/DoctorPrescribeMedicine';

// The form's auth context is plain .js with JSX; the row does not use it.
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ user: null }) }));

// The prescription form's medicine rows. Each row's labels name that row's own fields, and the
// drug-name box is a WAI-ARIA combobox: arrows move through the suggestions, Enter picks one,
// Escape closes the list. The name stays free text; the list only suggests.

type Row = { id: number; name: string; dose: string; frequency: string; duration: string; instructions: string };
const blank = (id: number): Row => ({ id, name: '', dose: '', frequency: 'OD', duration: '', instructions: '' });

function Rows({ count = 1 }: { count?: number }) {
  const [rows, setRows] = React.useState<Row[]>(Array.from({ length: count }, (_, i) => blank(i)));
  const change = (index: number, field: keyof Row, value: string) =>
    setRows((rs) => rs.map((r, i) => (i === index ? { ...r, [field]: value } : r)));
  return (
    <>
      {rows.map((row, index) => (
        <div key={row.id} data-testid={`row-${index}`}>
          <MedicineRow row={row} index={index} onChange={change} onRemove={() => {}} showRemove={false} />
        </div>
      ))}
    </>
  );
}

describe('prescription medicine row', () => {
  it("each row's labels name that row's own fields", () => {
    render(<Rows count={2} />);
    const second = within(screen.getByTestId('row-1'));
    for (const name of [/^Medicine Name/, /^Dose/, /^Frequency/, /^Duration/, /^Instructions/]) {
      const field = second.getByLabelText(name);
      expect(screen.getByTestId('row-1').contains(field)).toBe(true);
    }
    const ids = [...document.querySelectorAll('input, select')].map((el) => el.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('arrows move through the suggestions and Enter picks one', async () => {
    const user = userEvent.setup();
    render(<Rows />);
    const box = screen.getByRole('combobox', { name: /Medicine Name/ });
    expect(box.getAttribute('aria-expanded')).toBe('false');
    await user.type(box, 'met');
    expect(box.getAttribute('aria-expanded')).toBe('true');
    const options = within(screen.getByRole('listbox', { name: 'Suggested medicines' })).getAllByRole('option');
    expect(options.map((o) => o.textContent)).toEqual(['Metformin', 'Metoprolol', 'Metronidazole', 'Dexamethasone']);

    await user.keyboard('{ArrowDown}{ArrowDown}');
    const [, second] = options;
    expect(box.getAttribute('aria-activedescendant')).toBe(second?.id);
    expect(second?.getAttribute('aria-selected')).toBe('true');
    await user.keyboard('{Enter}');
    expect((box as HTMLInputElement).value).toBe('Metoprolol');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('Escape closes the list and keeps what was typed; free text is allowed', async () => {
    const user = userEvent.setup();
    render(<Rows />);
    const box = screen.getByRole('combobox', { name: /Medicine Name/ });
    await user.type(box, 'met');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(box.getAttribute('aria-expanded')).toBe('false');
    expect((box as HTMLInputElement).value).toBe('met');

    await user.clear(box);
    await user.type(box, 'Telmisartan 40');
    expect(screen.queryByRole('listbox')).toBeNull();
    await user.keyboard('{Enter}');
    expect((box as HTMLInputElement).value).toBe('Telmisartan 40');
  });
});
