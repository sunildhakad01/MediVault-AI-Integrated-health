import * as React from 'react';
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { PatientBannerView, stripeColour, type BannerPatient } from '../components/clinical/PatientBanner';

const base: BannerPatient = {
  id: 'pat-1',
  uniquePatientId: 'MV-ABCDEFGHJK',
  fullName: 'Asha Verma',
  dob: '1990-02-01',
  age: 36,
  gender: 'Female',
  allergyStatus: 'NOT_YET_ASSESSED',
  allergyStatusRecordedAt: null,
  patientReportedAllergies: [],
  hospital: { id: 'h1', name: 'Synthetic General Hospital' },
};

describe('PatientBannerView', () => {
  it('shows name, age/sex, MRN and hospital', () => {
    render(<PatientBannerView patient={base} />);
    const banner = screen.getByRole('region', { name: 'Patient: Asha Verma' });
    expect(banner.textContent).toContain('36 y · F');
    expect(banner.textContent).toContain('MV-ABCDEFGHJK');
    expect(banner.textContent).toContain('Synthetic General Hospital');
  });

  it('never shows an unassessed patient as allergy-free, and labels self-reports unverified', () => {
    render(<PatientBannerView patient={{ ...base, patientReportedAllergies: ['Penicillin'] }} />);
    const text = screen.getByTestId('patient-banner').textContent ?? '';
    expect(text).toContain('Allergies not yet assessed');
    expect(text).toContain('patient-reported (unverified): Penicillin');
    expect(text).not.toContain('NKA');
  });

  it('distinguishes NKA from known allergies', () => {
    const { rerender } = render(<PatientBannerView patient={{ ...base, allergyStatus: 'NO_KNOWN_ALLERGIES' }} />);
    expect(screen.getByTestId('patient-banner').textContent).toContain('NKA');
    rerender(<PatientBannerView patient={{ ...base, allergyStatus: 'KNOWN_ALLERGIES' }} />);
    expect(screen.getByTestId('patient-banner').textContent).toContain('Allergies recorded');
  });

  it('gives each patient a stable stripe colour', () => {
    expect(stripeColour('pat-1')).toBe(stripeColour('pat-1'));
    expect(stripeColour('pat-1')).not.toBe(stripeColour('pat-2'));
  });
});
