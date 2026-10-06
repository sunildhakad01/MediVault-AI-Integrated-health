import * as React from 'react';
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { GENERAL_ENCOUNTER } from '@medivault/clinical-core/forms';
import type { DiagnosisEntry, FieldDefinition } from '@medivault/clinical-core/fields';
import {
  CarriedValue,
  ComputedValue,
  DiagnosisListEditor,
  FieldRenderer,
  ObligationBadge,
} from '../components/clinical/fields';

// Phase 9.7 building blocks: one renderer for the field definitions shared with the API.

const field = (id: string) => GENERAL_ENCOUNTER.fields.find((f) => f.id === id) as FieldDefinition;

function Controlled({ id, initial = null }: { id: string; initial?: unknown }) {
  const [v, setV] = React.useState<unknown>(initial);
  return (
    <>
      <FieldRenderer
        field={field(id)}
        value={v}
        onChange={setV}
        state={{ required: false, missing: false, problem: null }}
      />
      <output data-testid="value">{JSON.stringify(v)}</output>
    </>
  );
}

describe('clinical field building blocks', () => {
  it('a number field keeps its unit and stores a number; clearing stores nothing', async () => {
    render(<Controlled id="vitals.temperature" />);
    const input = screen.getByLabelText(/Temperature/);
    expect(screen.getByText('°C')).toBeTruthy();
    await userEvent.type(input, '38.5');
    expect(screen.getByTestId('value').textContent).toBe('38.5');
    await userEvent.clear(input);
    expect(screen.getByTestId('value').textContent).toBe('null');
  });

  it('obligation badges: required, missing, recommended; optional shows nothing', () => {
    const { rerender, container } = render(<ObligationBadge obligation="M" required missing />);
    expect(screen.getByText('Required — missing')).toBeTruthy();
    rerender(<ObligationBadge obligation="R" required={false} missing={false} />);
    expect(screen.getByText('Recommended')).toBeTruthy();
    rerender(<ObligationBadge obligation="O" required={false} missing={false} />);
    expect(container.textContent).toBe('');
  });

  it('a problem from the shared validator is announced on the field', () => {
    render(
      <FieldRenderer
        field={field('vitals.pulse')}
        value={72.5}
        onChange={() => {}}
        state={{ required: false, missing: false, problem: 'must be a whole number' }}
      />,
    );
    expect(screen.getByRole('alert').textContent).toBe('must be a whole number');
    expect(screen.getByLabelText(/Pulse/).getAttribute('aria-invalid')).toBe('true');
  });

  it('computed values cannot be typed; carried values show their date and staleness', () => {
    render(
      <>
        <ComputedValue label="BMI" value={null} unit="kg/m2" calcId="bmi" />
        <CarriedValue carried={{ value: 61, unit: 'kg', effectiveAt: '2026-05-01T04:00:00Z', stale: true }} />
      </>,
    );
    expect(screen.getByText('Not enough information to calculate yet')).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByText(/Last recorded 61 kg on 01\/05\/2026/)).toBeTruthy();
    expect(screen.getByText(/out of date, measure again/)).toBeTruthy();
  });

  it('diagnoses: the first added is primary; an uncoded entry asks why', async () => {
    function Harness() {
      const [v, setV] = React.useState<DiagnosisEntry[]>([]);
      return (
        <QueryClientProvider client={new QueryClient()}>
          <DiagnosisListEditor value={v} onChange={setV} />
          <output data-testid="dx">{JSON.stringify(v)}</output>
        </QueryClientProvider>
      );
    }
    render(<Harness />);
    await userEvent.click(screen.getByRole('button', { name: 'Add diagnosis' }));
    await userEvent.type(screen.getByLabelText(/Diagnosis \(as written\)/), 'Viral fever');
    await userEvent.type(screen.getByLabelText(/Why is it not coded/), 'Code not found');
    expect(JSON.parse(screen.getByTestId('dx').textContent ?? '[]')).toEqual([
      { rank: 'PRIMARY', certainty: 'CONFIRMED', display: 'Viral fever', uncodedReason: 'Code not found' },
    ]);
    await userEvent.click(screen.getByRole('button', { name: 'Add diagnosis' }));
    expect(JSON.parse(screen.getByTestId('dx').textContent ?? '[]')[1].rank).toBe('SECONDARY');
    await userEvent.click(screen.getByRole('button', { name: 'Remove diagnosis 1' }));
    expect(JSON.parse(screen.getByTestId('dx').textContent ?? '[]')).toHaveLength(1);
  });
});
