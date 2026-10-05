import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

// Gate 8 / B-42: every clinical route about one patient renders the identity banner.
// Route crawl over pages/: any route under /doctor with a patient segment must be wrapped in
// PatientChartLayout; the teleconsult screen pins the appointment's patient explicitly.
const pagesDir = join(__dirname, '..', 'pages');

function routes(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? routes(p) : /\.(js|jsx|ts|tsx)$/.test(name) ? [p] : [];
  });
}

const all = routes(pagesDir).map((p) => ({
  file: p,
  route:
    '/' +
    relative(pagesDir, p)
      .replace(/\\/g, '/')
      .replace(/\.(js|jsx|ts|tsx)$/, ''),
}));

describe('patient identity banner on patient-context routes (B-42)', () => {
  const patientRoutes = all.filter((r) => r.route.startsWith('/doctor/') && r.route.includes('/patients/['));

  it('finds the patient chart routes', () => {
    expect(patientRoutes.map((r) => r.route)).toContain('/doctor/patients/[patientId]');
  });

  it.each(patientRoutes.map((r) => [r.route, r.file]))('%s renders PatientChartLayout', (_route, file) => {
    const src = readFileSync(file, 'utf8');
    expect(src).toMatch(/<PatientChartLayout\b/);
  });

  it('the teleconsult screen shows the banner and prescribes in-page, never in a new tab', () => {
    const src = readFileSync(join(pagesDir, 'consult', '[appointmentId].js'), 'utf8');
    expect(src).toMatch(/<PatientBannerView\b/);
    expect(src).toMatch(/<Drawer\b/);
    expect(src).not.toMatch(/window\.open\([^)]*prescribe/);
  });

  it('no clinical screen opens prescribing in a new tab or passes demographics in the URL', () => {
    for (const f of routes(join(__dirname, '..', 'components'))) {
      const src = readFileSync(f, 'utf8');
      expect(src, f).not.toMatch(/window\.open\([^)]*prescribe/);
      expect(src, f).not.toMatch(/params\.set\(['"]patient(Name|Age|Gender|Blood)/);
    }
  });
});
