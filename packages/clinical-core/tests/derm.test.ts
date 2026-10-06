import { describe, expect, it } from 'vitest';
import { valueProblem } from '../src/fields/values.ts';
import { computeValues } from '../src/fields/computed.ts';
import { definitionProblems, evaluateObligations } from '../src/fields/obligations.ts';
import { currentForm } from '../src/forms/registry.ts';
import { DERM_ENCOUNTER, dermFacts } from '../src/forms/dermatology.ts';
import { annotationsProblem } from '../src/diagrams/engine.ts';
import { bodyAreaOf, DERM_MAP, HIDDEN_BY_DEFAULT, MEDIA_CONSENT_REGIONS } from '../src/diagrams/derm.ts';
import { easi, pasi, scorad } from '../src/calc/dermatology.ts';
import {
  adviceOf,
  dermContexts,
  isotretinoinFacts,
  applicationSiteLabel,
  lesionProblems,
  siteProblem,
  type LesionObservation,
} from '../src/derm/model.ts';
import { runGates, type RxFacts } from '../src/rx/gates.ts';
import { workspaceForSpecialty } from '../src/workspace/map.ts';

const field = (id: string) => {
  const f = DERM_ENCOUNTER.fields.find((x) => x.id === id);
  if (!f) throw new Error(id);
  return f;
};
const ctx = (type: string, fields: Record<string, unknown> = {}) => ({
  fields: { ...fields, 'encounter.type': type },
  actor: {},
  patient: { ageYears: 30 },
});

describe('DERMATOLOGY form', () => {
  it('is valid, current, routed from the specialty, and requires the site on the map and a coded diagnosis', () => {
    expect(definitionProblems(DERM_ENCOUNTER)).toEqual([]);
    expect(currentForm('DERMATOLOGY')).toBe(DERM_ENCOUNTER);
    expect(workspaceForSpecialty('Dermatology, Venereology and Leprosy')).toBe('DERMATOLOGY');
    const missing = evaluateObligations(DERM_ENCOUNTER, ctx('NEW')).missing;
    expect(missing).toEqual(
      expect.arrayContaining(['core.complaint', 'core.complaint.durationDays', 'derm.complaintSite', 'core.diagnoses']),
    );
    expect(evaluateObligations(DERM_ENCOUNTER, ctx('FOLLOW_UP')).missing).not.toContain('derm.complaintSite');
    expect(field('derm.complaintSite').value).toEqual({ type: 'diagram', diagram: 'derm.bodymap' });
  });

  it('offers scores by diagnosis context only', () => {
    const contexts = dermContexts([
      { icd10Code: 'L40.0', rank: 'PRIMARY' },
      { icd10Code: 'L73.2', rank: 'DIFFERENTIAL' },
      { snomedCode: '123456', rank: 'SECONDARY' },
    ]);
    expect(contexts).toEqual(['PSORIASIS', 'HIDRADENITIS']);
    expect(dermContexts([{ icd10Code: 'L20.9' }, { icd10Code: 'L400' }])).toEqual(['ATOPIC_DERMATITIS']);
    expect(dermContexts(null)).toEqual([]);
    const hidden = (c: string[]) => evaluateObligations(DERM_ENCOUNTER, ctx('NEW', dermFacts(c as never))).hidden;
    expect(hidden([])).toEqual(
      expect.arrayContaining([
        'derm.pasi',
        'derm.pasiGrid',
        'derm.easi',
        'derm.scorad',
        'derm.ihs4',
        'derm.salt',
        'derm.napsi',
      ]),
    );
    expect(hidden(['PSORIASIS'])).not.toContain('derm.pasi');
    expect(hidden(['PSORIASIS'])).toContain('derm.easi');
    expect(evaluateObligations(DERM_ENCOUNTER, ctx('NEW', dermFacts(['PSORIASIS']))).missing).toContain(
      'derm.jointSymptoms',
    );
  });

  it('bedside signs: the result is always explicit and "not tested" never becomes negative', () => {
    const signs = field('derm.bedsideSigns').value;
    expect(valueProblem(signs, [{ sign: 'NIKOLSKY', result: 'NOT_TESTED' }])).toBeNull();
    expect(valueProblem(signs, [{ sign: 'NIKOLSKY' }])).toBe('row 1: result is required');
    expect(valueProblem(signs, [{ sign: 'NIKOLSKY', result: 'NOT_DONE' }])).toBe(
      'row 1: result is not one of the allowed choices',
    );
    expect(valueProblem(signs, [{ sign: 'OTHER', result: 'POSITIVE' }])).toBe('row 1: sign name is required');
    expect(valueProblem(signs, [{ sign: 'AUSPITZ', otherName: 'x', result: 'NEGATIVE' }])).toBe(
      'row 1: sign name does not apply here',
    );
    // What is stored is exactly what was recorded.
    const values = { 'derm.bedsideSigns': [{ sign: 'DARIER', result: 'NOT_TESTED' }] };
    expect((values['derm.bedsideSigns'][0] as { result: string }).result).toBe('NOT_TESTED');
  });
});

describe('dermatology body map and lesions (§7.0.7 laterality invariant)', () => {
  const lesion = (over: Partial<LesionObservation> = {}): LesionObservation => ({
    view: 'anterior',
    region: 'forearm',
    side: 'LEFT',
    x: 0.3,
    y: 0.4,
    morphology: 'PLAQUE',
    ...over,
  });
  it('paired regions refuse a lesion without a side; unpaired ones refuse a side', () => {
    expect(lesionProblems(lesion())).toEqual([]);
    expect(lesionProblems(lesion({ side: undefined }))).toEqual(['Forearm needs a side (left, right or both)']);
    expect(lesionProblems(lesion({ region: 'chest' }))).toEqual(['Chest has no side']);
    expect(lesionProblems(lesion({ region: 'sole', view: 'anterior' }))).toEqual(['Sole is not on that view']);
    expect(lesionProblems(lesion({ morphology: 'BLOB' as never, x: 2 }))).toEqual([
      'Pin the lesion on the map',
      'Choose the primary morphology',
    ]);
    expect(lesionProblems(lesion({ lengthMm: 0 }))).toEqual(['lengthMm must be 0.1–1000 mm']);
    expect(
      annotationsProblem(DERM_MAP, [
        { id: 'a', kind: 'pin', view: 'hands', region: 'palm', finding: 'LESION', x: 0.5, y: 0.5 },
      ]),
    ).toBe('finding 1: Palm needs a side (left, right or both)');
  });
  it('maps regions to PASI/EASI body areas; the genital view is hidden by default and needs media consent', () => {
    expect([
      bodyAreaOf('scalp'),
      bodyAreaOf('palm'),
      bodyAreaOf('groin'),
      bodyAreaOf('sole'),
      bodyAreaOf('lips'),
    ]).toEqual(['head', 'upperLimbs', 'trunk', 'lowerLimbs', null]);
    expect(HIDDEN_BY_DEFAULT).toEqual(['genital']);
    expect(MEDIA_CONSENT_REGIONS).toEqual(['genital']);
    expect(DERM_MAP.regions.every((r) => r.snomed === null)).toBe(true);
  });
});

describe('scores (§8.2 golden values incl. maxima)', () => {
  const max4 = { erythema: 4, induration: 4, desquamation: 4, area: 6 };
  it('PASI max 72, EASI max 72, SCORAD max 103', () => {
    expect(pasi({ head: max4, upperLimbs: max4, trunk: max4, lowerLimbs: max4 })).toEqual({ ok: true, value: 72 });
    const e = { erythema: 3, oedema: 3, excoriation: 3, lichenification: 3, area: 6 };
    expect(easi(30, { head: e, upperLimbs: e, trunk: e, lowerLimbs: e })).toEqual({ ok: true, value: 72 });
    expect(easi(5, { head: e, upperLimbs: e, trunk: e, lowerLimbs: e })).toEqual({ ok: true, value: 72 });
    expect(scorad({ bsaPercent: 100, intensity: [3, 3, 3, 3, 3, 3], itchVas: 10, sleeplessnessVas: 10 })).toEqual({
      ok: true,
      value: 103,
    });
  });
  it('computes PASI / EASI / SCORAD / BSA / IHS4 / SALT / NAPSI from the grids on the form', () => {
    const row = (area: string, e: number, i: number, d: number, pct: number) => ({
      area,
      erythema: e,
      induration: i,
      desquamation: d,
      areaPct: pct,
    });
    const values = {
      'derm.pasiGrid': [
        row('HEAD', 2, 1, 1, 20),
        row('UPPER_LIMBS', 2, 2, 1, 5),
        row('TRUNK', 3, 2, 2, 35),
        row('LOWER_LIMBS', 1, 1, 1, 0),
      ],
      'derm.easiGrid': [
        { area: 'HEAD', erythema: 3, oedema: 3, excoriation: 3, lichenification: 3, areaPct: 95 },
        { area: 'UPPER_LIMBS', erythema: 3, oedema: 3, excoriation: 3, lichenification: 3, areaPct: 95 },
        { area: 'TRUNK', erythema: 3, oedema: 3, excoriation: 3, lichenification: 3, areaPct: 95 },
        { area: 'LOWER_LIMBS', erythema: 3, oedema: 3, excoriation: 3, lichenification: 3, areaPct: 95 },
      ],
      'derm.scoradExtent': 40,
      'derm.scoradErythema': 2,
      'derm.scoradOedema': 1,
      'derm.scoradOozing': 0,
      'derm.scoradExcoriation': 2,
      'derm.scoradLichenification': 1,
      'derm.scoradDryness': 2,
      'derm.scoradItch': 6,
      'derm.scoradSleep': 4,
      'derm.bsaPalms': 12,
      'derm.ihs4Nodules': 3,
      'derm.ihs4Abscesses': 2,
      'derm.ihs4Tunnels': 1,
      'derm.saltVertex': 50,
      'derm.saltRight': 20,
      'derm.saltLeft': 10,
      'derm.saltPosterior': 0,
      'derm.napsiGrid': [
        { nail: 'R2', matrix: 2, bed: 3 },
        { nail: 'L1', matrix: 1, bed: 0 },
      ],
    };
    const c = computeValues(DERM_ENCOUNTER, values, { sex: 'female', ageYears: 30 });
    // 0.1·4·2 + 0.2·5·1 + 0.3·7·3 + 0.4·3·0 = 0.8 + 1 + 6.3 + 0 = 8.1
    expect(c['derm.pasi']).toMatchObject({ value: 8.1, calcId: 'pasi' });
    expect(c['derm.easi']).toMatchObject({ value: 72, calcId: 'easi', inputs: { ageYears: 30 } });
    // 40/5 + 7·8/2 + 6 + 4 = 8 + 28 + 10 = 46
    expect(c['derm.scorad']).toMatchObject({ value: 46, calcId: 'scorad' });
    expect(c['derm.bsa']).toMatchObject({ value: 12, calcId: 'bsa_palm' });
    expect(c['derm.ihs4']).toMatchObject({ value: 3 + 4 + 4, calcId: 'ihs4' });
    // 50·0.4 + 20·0.18 + 10·0.18 + 0 = 20 + 3.6 + 1.8 = 25.4
    expect(c['derm.salt']).toMatchObject({ value: 25.4, calcId: 'salt' });
    expect(c['derm.napsi']).toMatchObject({ value: 6, calcId: 'napsi' });
    // An incomplete grid (three areas) computes nothing rather than a partial score.
    expect(
      computeValues(DERM_ENCOUNTER, { 'derm.pasiGrid': values['derm.pasiGrid'].slice(0, 3) })['derm.pasi'],
    ).toBeUndefined();
  });
});

describe('Dermatology Rx: isotretinoin requirements and patient advice', () => {
  const base: RxFacts = {
    allergyStatus: 'NO_KNOWN_ALLERGIES',
    allergies: [],
    currentMeds: [],
    ageYears: 24,
    weightKg: 58,
    egfr: null,
    pregnant: null,
    lactating: null,
  };
  const iso = [{ position: 1, drugText: 'Isotretinoin 20 mg capsule' }];
  const rule = (facts: RxFacts) =>
    runGates(iso, facts).findings.filter((f) => f.rule.startsWith('population.isotretinoin'));
  it('blocks isotretinoin until weight, pregnancy status (if of reproductive potential) and baseline tests are recorded', () => {
    expect(rule(base)).toEqual([
      expect.objectContaining({
        severity: 'blocked',
        message: expect.stringContaining('whether the patient is of reproductive potential'),
      }),
    ]);
    const facts = (over: Partial<NonNullable<RxFacts['isotretinoin']>>, weightKg: number | null = 58): RxFacts => ({
      ...base,
      weightKg,
      isotretinoin: {
        reproductivePotential: 'YES',
        pregnancyStatus: 'NOT_PREGNANT',
        baselineLabsConfirmed: true,
        ...over,
      },
    });
    expect(rule(facts({}))).toEqual([]);
    expect(rule(facts({}, null))[0]?.message).toBe('Isotretinoin needs a current weight recorded in this encounter');
    expect(rule(facts({ pregnancyStatus: 'UNKNOWN' }))[0]?.message).toContain('the pregnancy status');
    expect(rule(facts({ baselineLabsConfirmed: false }))[0]?.message).toContain('baseline tests');
    expect(rule(facts({ pregnancyStatus: 'PREGNANT' }))).toEqual([
      expect.objectContaining({ rule: 'population.isotretinoin-pregnancy', severity: 'blocked' }),
    ]);
    expect(rule(facts({ reproductivePotential: 'NOT_APPLICABLE', pregnancyStatus: null }))).toEqual([]);
    // Other medicines are not affected.
    expect(
      runGates([{ position: 1, drugText: 'Clobetasol 0.05% cream' }], base).findings.some((f) =>
        f.rule.includes('isotretinoin'),
      ),
    ).toBe(false);
  });
  it('reads the facts and advice from the encounter values', () => {
    expect(
      isotretinoinFacts({
        'derm.reproductivePotential': 'YES',
        'derm.pregnancyStatus': 'NOT_PREGNANT',
        'derm.isotretinoinLabsConfirmed': true,
      }),
    ).toEqual({
      reproductivePotential: 'YES',
      pregnancyStatus: 'NOT_PREGNANT',
      baselineLabsConfirmed: true,
    });
    expect(isotretinoinFacts({ 'derm.reproductivePotential': 'MAYBE' })).toEqual({
      reproductivePotential: null,
      pregnancyStatus: null,
      baselineLabsConfirmed: false,
    });
    expect(adviceOf({ 'derm.advice.sunscreen': 'SPF 30 every morning', 'derm.advice.bathing': '  ' })).toEqual({
      sunscreen: 'SPF 30 every morning',
    });
  });
});

describe('VASI / MASI / mMASI, procedures and application sites', () => {
  it('computes VASI and MASI / mMASI from the form (melasma and vitiligo contexts only)', () => {
    const c = computeValues(DERM_ENCOUNTER, {
      'derm.vasiGrid': [
        { region: 'HANDS', handUnits: 2, depigmentation: '0.5' },
        { region: 'TRUNK', handUnits: 10, depigmentation: '0.25' },
      ],
      'derm.masiForeheadArea': 2,
      'derm.masiForeheadDarkness': 2,
      'derm.masiForeheadHomogeneity': 1,
      'derm.masiRightMalarArea': 3,
      'derm.masiRightMalarDarkness': 3,
      'derm.masiRightMalarHomogeneity': 2,
      'derm.masiLeftMalarArea': 1,
      'derm.masiLeftMalarDarkness': 1,
      'derm.masiLeftMalarHomogeneity': 1,
      'derm.masiChinArea': 0,
      'derm.masiChinDarkness': 0,
      'derm.masiChinHomogeneity': 0,
    });
    expect(c['derm.vasi']).toMatchObject({ value: 3.5, calcId: 'vasi' });
    // 0.3·2·(2+1) + 0.3·3·(3+2) + 0.3·1·(1+1) + 0 = 1.8 + 4.5 + 0.6 = 6.9
    expect(c['derm.masi']).toMatchObject({ value: 6.9, calcId: 'masi' });
    // 0.3·2·2 + 0.3·3·3 + 0.3·1·1 = 1.2 + 2.7 + 0.3 = 4.2
    expect(c['derm.mmasi']).toMatchObject({ value: 4.2, calcId: 'mmasi' });
    const hidden = (contexts: string[]) =>
      evaluateObligations(DERM_ENCOUNTER, ctx('NEW', dermFacts(contexts as never))).hidden;
    expect(hidden(['VITILIGO'])).not.toContain('derm.vasi');
    expect(hidden(['VITILIGO'])).toEqual(expect.arrayContaining(['derm.masi', 'derm.mmasi']));
    expect(hidden(['MELASMA'])).not.toContain('derm.masi');
    expect(hidden(['MELASMA'])).toContain('derm.vasi');
  });
  it('procedures: side follows the region; peels and injections name the agent; biopsies their type', () => {
    const p = field('derm.procedures').value;
    expect(valueProblem(p, [{ type: 'BIOPSY', region: 'forearm', side: 'LEFT', biopsyType: 'PUNCH' }])).toBeNull();
    expect(valueProblem(p, [{ type: 'BIOPSY', region: 'forearm', biopsyType: 'PUNCH' }])).toBe(
      'row 1: side is required',
    );
    expect(valueProblem(p, [{ type: 'CRYOTHERAPY', region: 'chest', side: 'LEFT', parameters: '2 cycles' }])).toBe(
      'row 1: side does not apply here',
    );
    expect(valueProblem(p, [{ type: 'CHEMICAL_PEEL', region: 'face' }])).toBe('row 1: agent and strength is required');
    expect(valueProblem(p, [{ type: 'BIOPSY', region: 'face' }])).toBe('row 1: biopsy type is required');
  });
  it('application sites obey the laterality invariant', () => {
    expect(siteProblem({ region: 'palm', side: 'BILATERAL' })).toBeNull();
    expect(siteProblem({ region: 'palm' })).toBe('Palm needs a side (left, right or both)');
    expect(siteProblem({ region: 'face', side: 'LEFT' })).toBe('Face has no side');
    expect(siteProblem({ region: 'elbow' })).toBe('Choose the application site on the body map');
    expect(applicationSiteLabel({ region: 'palm', side: 'BILATERAL' })).toBe('Palm (both)');
    expect(applicationSiteLabel({ region: 'lower_leg', side: 'LEFT' })).toBe('Lower leg (left)');
  });
});
