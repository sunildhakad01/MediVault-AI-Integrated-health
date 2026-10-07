import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClientProvider } from '@tanstack/react-query';

// Phase 10e controls: the periodontal chart's fast keyboard entry (a digit sets the depth and
// moves to the next site, B marks bleeding), the odontogram's tooth names in words whatever the
// notation, and the procedure form's local-anaesthetic preview (a hard stop cannot be saved).

const get = vi.fn();
vi.mock('../utils/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/api')>()),
  default: { get: (...a: unknown[]) => get(...a), request: vi.fn() },
}));

const { makeQueryClient } = await import('../lib/api/query');
const { OdontogramPanel, PerioPanel, ProceduresPanel } = await import('../components/clinical/encounter/DentalPanels');

const answer = (map: Record<string, unknown>) =>
  get.mockImplementation((url: string) => {
    const data = map[url];
    return data === undefined
      ? Promise.reject(new Error(`unexpected ${url}`))
      : Promise.resolve({ data: { success: true, data } });
  });
const mount = (ui: React.ReactElement) =>
  render(<QueryClientProvider client={makeQueryClient()}>{ui}</QueryClientProvider>);

afterEach(() => {
  get.mockReset();
  window.localStorage.clear();
});

describe('periodontal chart fast entry', () => {
  it('a digit sets the probing depth and moves to the next site; B marks bleeding at the site just typed', async () => {
    answer({
      '/v1/dental/encounters/e1/perio': {
        editable: true,
        chart: null,
        version: null,
        summary: null,
        previous: null,
        suggestion: {
          stage: { value: null, reason: 'Needs the chart', calc: 'calc:perio_stage_suggestion@1' },
          grade: { value: null, reason: 'Needs bone loss', calc: 'calc:perio_grade_suggestion@1' },
        },
        problems: [],
      },
    });
    const user = userEvent.setup();
    mount(
      <PerioPanel
        encounterId="e1"
        signed={false}
        values={{ 'dental.boneLossPercent': 40, 'dental.teethLostPerio': 0 }}
        ageYears={46}
      />,
    );
    const mb = await screen.findByLabelText('Tooth 18 MB probing depth (mm)');
    await user.click(mb);
    await user.keyboard('5');
    expect((mb as HTMLInputElement).value).toBe('5');
    const b = screen.getByLabelText('Tooth 18 B probing depth (mm)');
    expect(document.activeElement).toBe(b);
    // B marks bleeding at the site just typed (18 MB), not where the cursor moved to.
    await user.keyboard('b');
    const pressed = (name: string) => screen.getByRole('button', { name }).getAttribute('aria-pressed');
    expect(pressed('Tooth 18 MB bleeding on probing')).toBe('true');
    expect(pressed('Tooth 18 B bleeding on probing')).toBe('false');
    await user.keyboard('3');
    expect((b as HTMLInputElement).value).toBe('3');
    expect(document.activeElement).toBe(screen.getByLabelText('Tooth 18 DB probing depth (mm)'));
    // The summary and the suggestion follow the chart as it is typed.
    expect(screen.getByText(/Bleeding on probing 50 %/)).toBeTruthy();
    // Depths of 4 mm or more stand out.
    expect(mb.className).toContain('border-red-700');
    expect(screen.getByRole('button', { name: 'Save periodontal chart' })).toBeTruthy();
  });
});

describe('odontogram', () => {
  it('names each tooth in words, whatever the notation, and lists what is recorded', async () => {
    answer({
      '/v1/clinical-images/patient/p1': [],
      '/v1/dental/encounters/e1/odontogram': {
        editable: true,
        draft: {
          id: 'v1',
          versionNo: 1,
          encounterId: 'e1',
          at: '2026-10-07T04:00:00Z',
          signed: false,
          version: 1,
          content: {
            dentition: 'PERMANENT',
            teeth: [{ tooth: 16, items: [{ surface: 'O_I', code: 'CARIES', state: 'EXISTING', icdas: 5 }] }],
          },
        },
        previous: null,
        suggested: null,
        diff: [],
        problems: [],
      },
    });
    const user = userEvent.setup();
    mount(<OdontogramPanel encounterId="e1" signed={false} patientId="p1" appointmentId="a1" />);
    const t16 = await screen.findByRole('button', {
      name: /^Tooth 16, upper right first molar \(FDI 16\): Caries ICDAS 5/,
    });
    expect(t16).toBeTruthy();
    await user.click(screen.getByText('Universal', { exact: true }));
    expect(screen.getByRole('button', { name: /^Tooth 3, upper right first molar \(FDI 16\)/ })).toBeTruthy();
    await user.click(screen.getByText('Palmer', { exact: true }));
    await user.click(screen.getByRole('button', { name: /upper right first molar \(FDI 16\)/ }));
    expect(screen.getByText(/upper right first molar \(FDI 16\)$/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Remove caries' })).toBeTruthy();
  });
});

describe('procedure local anaesthetic preview', () => {
  it('shows the visit total for the weight and cannot save above the maximum', async () => {
    answer({
      '/v1/dental/encounters/e1/procedures': {
        editable: true,
        procedures: [],
        la: null,
        weight: { kg: 20, source: 'this visit' },
      },
    });
    const user = userEvent.setup();
    mount(<ProceduresPanel encounterId="e1" signed={false} />);
    await user.click(await screen.findByRole('button', { name: 'Local anaesthetic given' }));
    await user.selectOptions(screen.getByLabelText(/^Agent/), 'articaine_4_adrenaline');
    await user.clear(screen.getByLabelText(/^Cartridges/));
    await user.type(screen.getByLabelText(/^Cartridges/), '2');
    await user.type(screen.getByLabelText(/^Cartridge volume/), '1.7');
    await waitFor(() => expect(screen.getByText(/With this procedure: Local anaesthetic at 97.1 %/)).toBeTruthy());
    expect((screen.getByRole('button', { name: 'Save procedure' }) as HTMLButtonElement).disabled).toBe(false);
    await user.clear(screen.getByLabelText(/^Cartridges/));
    await user.type(screen.getByLabelText(/^Cartridges/), '3');
    expect(screen.getByText(/above the maximum for 20 kg/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Save procedure' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
