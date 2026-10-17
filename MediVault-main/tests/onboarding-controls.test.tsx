import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';

// Phase 10f controls: the onboarding wizard shows the workspace the specialty opens and a
// profession mismatch, and cannot submit while something required is missing; the hospital's
// verification panel cannot approve a mismatch.

const get = vi.fn();
vi.mock('../utils/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/api')>()),
  default: { get: (...a: unknown[]) => get(...a), post: vi.fn(), request: vi.fn() },
}));

const { makeQueryClient } = await import('../lib/api/query');
const { default: OnboardingWizard } = await import('../components/doctor/OnboardingWizard');
const { default: DoctorVerification } = await import('../components/hospital/DoctorVerification');

const answer = (map: Record<string, unknown>) =>
  get.mockImplementation((url: string) => {
    const data = map[url];
    return data === undefined
      ? Promise.reject(new Error(`unexpected ${url}`))
      : Promise.resolve({ data: { success: true, data } });
  });
const mount = (ui: React.ReactElement) =>
  render(<QueryClientProvider client={makeQueryClient()}>{ui}</QueryClientProvider>);
afterEach(() => get.mockReset());

const profile = {
  fullName: 'Synthetic Doctor',
  professionType: 'MEDICAL_PRACTITIONER',
  degree: 'MBBS',
  medicalCouncil: 'Synthetic Council',
  medicalCouncilRegNo: 'SC-1',
  hprId: null,
  department: 'Medicine',
  specialization: 'Dentistry',
  subspecialty: null,
  experienceYears: 3,
  languagesSpoken: ['Hindi'],
  consultationModes: ['IN_PERSON'],
  consultationFeePaise: 50000,
  bio: null,
};
const PROBLEM =
  'The Dentistry workspace needs a dental surgeon; this clinician is registered as a medical practitioner';

describe('onboarding wizard', () => {
  it('shows the workspace and the mismatch, and cannot submit while items are missing', async () => {
    answer({
      '/v1/doctors/me/onboarding': {
        id: 'd1',
        version: 3,
        status: 'pending_hospital',
        rejectionReason: null,
        submittedAt: null,
        editable: true,
        hospital: { id: 'h1', name: 'Synthetic Hospital', independent: false },
        profile,
        workspace: { workspace: 'DENTISTRY', label: 'Dentistry', mapped: true, problem: PROBLEM },
        hasSignature: false,
        documents: [],
        specialties: ['Dentistry', 'Dermatology'],
        departments: ['Medicine'],
        missing: ['Signature image', 'Council registration certificate (upload)'],
      },
    });
    mount(<OnboardingWizard />);
    expect(await screen.findByText(/Awaiting verification by your hospital/)).toBeTruthy();
    expect(screen.getByText(/Workspace for Dentistry:/).parentElement?.textContent).toContain('Dentistry');
    expect(screen.getByText(new RegExp(`${PROBLEM}\\. Your hospital cannot verify`))).toBeTruthy();
    expect(screen.getByText('Council registration certificate (upload)')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Submit for verification' }) as HTMLButtonElement).disabled).toBe(true);
    // The hospital and profession are shown, not edited.
    expect(screen.getByText('Synthetic Hospital')).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: /profession/i })).toBeNull();
  });
});

describe('verification panel', () => {
  it('cannot approve a profession that does not fit the workspace', async () => {
    answer({
      '/v1/hospitals/me/doctors/d1/onboarding': {
        id: 'd1',
        status: 'pending_hospital',
        submittedAt: '2026-10-17T05:00:00Z',
        rejectionReason: null,
        profile,
        workspace: { workspace: 'DENTISTRY', label: 'Dentistry', mapped: true, problem: PROBLEM },
        hasSignature: true,
        documents: [
          {
            id: 'x1',
            kind: 'REGISTRATION_CERTIFICATE',
            label: 'Council registration certificate',
            filename: 'smc.pdf',
            mimeType: 'application/pdf',
            createdAt: '2026-10-17T05:00:00Z',
            withdrawnAt: null,
            version: 1,
          },
        ],
      },
    });
    mount(<DoctorVerification doctorId="d1" onDecided={() => undefined} />);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain(PROBLEM);
    expect((screen.getByRole('button', { name: 'Verify credentials' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('button', { name: 'Download council registration certificate' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Return for correction' })).toBeTruthy();
  });
});
