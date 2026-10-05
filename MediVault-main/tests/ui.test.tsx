import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  Button,
  Combobox,
  ConfirmDialog,
  DataTable,
  Field,
  Input,
  NumberWithUnit,
  TriState,
  type ComboOption,
  type TriStateValue,
} from '../components/ui';

describe('Button', () => {
  it('defaults to type=button and blocks clicks while loading', async () => {
    const onClick = vi.fn();
    render(
      <Button loading onClick={onClick}>
        Save
      </Button>,
    );
    const btn = screen.getByRole('button', { name: 'Save' });
    expect(btn.getAttribute('type')).toBe('button');
    expect(btn.getAttribute('aria-busy')).toBe('true');
    await userEvent.click(btn);
    expect(onClick).not.toHaveBeenCalled();
  });
});

describe('Field', () => {
  it('ties label, help and error to the control', () => {
    render(
      <Field label="Weight" help="In kilograms" error="Required" required>
        {(c) => <Input {...c} />}
      </Field>,
    );
    const input = screen.getByLabelText(/Weight/);
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.getAttribute('aria-required')).toBe('true');
    const described = input.getAttribute('aria-describedby')?.split(' ') ?? [];
    expect(described).toHaveLength(2);
    expect(screen.getByRole('alert').textContent).toBe('Required');
  });
});

describe('TriState', () => {
  function Harness({ onChange }: { onChange: (v: TriStateValue) => void }) {
    const [v, setV] = React.useState<TriStateValue | null>(null);
    return (
      <TriState
        label="Babinski sign"
        value={v}
        onChange={(n) => {
          setV(n);
          onChange(n);
        }}
      />
    );
  }

  it("has no default and records 'Not tested' as its own value", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const radios = screen.getAllByRole('radio');
    expect(radios.every((r) => !(r as HTMLInputElement).checked)).toBe(true);
    await userEvent.click(screen.getByLabelText('Not tested'));
    expect(onChange).toHaveBeenLastCalledWith('NOT_TESTED');
    expect((screen.getByLabelText('Negative') as HTMLInputElement).checked).toBe(false);
  });
});

describe('NumberWithUnit', () => {
  it('reports an empty input as null, never 0, and announces the unit', async () => {
    const onChange = vi.fn();
    render(
      <>
        <label htmlFor="hb">Haemoglobin</label>
        <NumberWithUnit id="hb" value={12} unit="g/dL" onChange={onChange} />
      </>,
    );
    const input = screen.getByLabelText('Haemoglobin');
    expect(input.getAttribute('aria-describedby')).toContain('hb-unit');
    await userEvent.clear(input);
    expect(onChange).toHaveBeenLastCalledWith(null);
  });
});

describe('ConfirmDialog', () => {
  it('names the action, stays open and shows the error when the request fails', async () => {
    const onOpenChange = vi.fn();
    const onConfirm = vi.fn().mockRejectedValue(new Error('Server refused: still has active consents'));
    render(
      <ConfirmDialog
        open
        onOpenChange={onOpenChange}
        title="Deactivate account?"
        description="Asha Verma will no longer be able to sign in."
        confirmLabel="Deactivate Asha Verma's account"
        onConfirm={onConfirm}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: "Deactivate Asha Verma's account" }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('still has active consents'));
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it('closes only after the server confirms', async () => {
    const onOpenChange = vi.fn();
    let resolve!: () => void;
    const onConfirm = vi.fn(() => new Promise<void>((r) => (resolve = r)));
    render(
      <ConfirmDialog
        open
        onOpenChange={onOpenChange}
        title="Revoke consent?"
        description="Dr. Rao loses access."
        confirmLabel="Revoke Dr. Rao's access"
        onConfirm={onConfirm}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: "Revoke Dr. Rao's access" }));
    expect(onOpenChange).not.toHaveBeenCalled();
    resolve();
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });
});

describe('Combobox', () => {
  const options: ComboOption[] = [
    { value: 'a', label: 'Amlodipine 5 mg' },
    { value: 'b', label: 'Atorvastatin 10 mg' },
  ];

  it('only yields a value when an option is chosen, never free text', async () => {
    const onChange = vi.fn();
    render(
      <>
        <label htmlFor="drug">Medicine</label>
        <Combobox id="drug" options={options} value={null} onChange={onChange} />
      </>,
    );
    const input = screen.getByRole('combobox', { name: 'Medicine' });
    await userEvent.type(input, 'ator');
    expect(screen.getAllByRole('option')).toHaveLength(1);
    expect(onChange).not.toHaveBeenCalledWith(expect.objectContaining({ label: 'ator' }));
    await userEvent.keyboard('{ArrowDown}{Enter}');
    expect(onChange).toHaveBeenLastCalledWith(options[1]);
  });
});

describe('DataTable', () => {
  it('shows the error state with the request id', () => {
    render(
      <DataTable
        caption="Appointments"
        columns={[]}
        rows={undefined}
        rowKey={() => 'x'}
        error={{ message: 'Network error', requestId: 'req-123' }}
      />,
    );
    expect(screen.getByRole('alert').textContent).toContain('req-123');
  });
});
