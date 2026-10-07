import { describe, expect, it } from 'vitest';
import { definitionProblems, evaluateObligations } from '../src/fields/obligations.ts';
import { valueProblem } from '../src/fields/values.ts';
import { currentForm } from '../src/forms/registry.ts';
import { DENTAL_ENCOUNTER, dentalFacts } from '../src/forms/dentistry.ts';
import { workspaceForSpecialty } from '../src/workspace/map.ts';
import { FDI_TEETH, toothName } from '../src/dental/notation.ts';
import { dentalAlerts } from '../src/dental/history.ts';
import {
  carryForward,
  diffOdontograms,
  itemProblem,
  odontogramProblems,
  plannedItems,
  type ChartItem,
  type ChartTooth,
  type OdontogramContent,
} from '../src/dental/odontogram.ts';
import { furcationEntrances, perioProblems, perioSummary, sextantOf, type PerioChart } from '../src/dental/perio.ts';
import { laVisitCheck, procedureProblems, type ProcedureRecord } from '../src/dental/procedures.ts';
import { perioStageSuggestion } from '../src/calc/dentistry.ts';

const ctx = (fields: Record<string, unknown> = {}) => ({
  fields: { 'encounter.type': 'NEW', ...fields },
  actor: {},
  patient: { ageYears: 40 },
});
const field = (id: string) => {
  const f = DENTAL_ENCOUNTER.fields.find((x) => x.id === id);
  if (!f) throw new Error(id);
  return f;
};

describe('DENTISTRY form', () => {
  it('is valid, current and routed from the specialty; the complaint is keyed to teeth and habits are always asked', () => {
    expect(definitionProblems(DENTAL_ENCOUNTER)).toEqual([]);
    expect(currentForm('DENTISTRY')).toBe(DENTAL_ENCOUNTER);
    expect(workspaceForSpecialty('Dentistry')).toBe('DENTISTRY');
    expect(evaluateObligations(DENTAL_ENCOUNTER, ctx()).missing).toEqual(
      expect.arrayContaining(['core.complaint', 'dental.complaintTeeth', 'dental.habitsScreen', 'core.diagnoses']),
    );
    expect(valueProblem(field('dental.complaintTeeth').value, [{ tooth: '19' }])).toBe(
      'row 1: tooth (fdi) is not one of the allowed choices',
    );
  });

  it('positive habits make the habit rows and the oral cancer / OSMF screen mandatory', () => {
    const screen = [
      'dental.habits',
      'dental.mucosaExam',
      'dental.blanching',
      'dental.fibrousBands',
      'dental.mouthOpeningMm',
      'dental.tongueProtrusionMm',
    ];
    const none = evaluateObligations(DENTAL_ENCOUNTER, ctx({ 'dental.habitsScreen': 'NONE' })).missing;
    for (const id of screen) expect(none).not.toContain(id);
    const positive = evaluateObligations(DENTAL_ENCOUNTER, ctx({ 'dental.habitsScreen': 'PRESENT' })).missing;
    expect(positive).toEqual(expect.arrayContaining(screen));
    expect(
      evaluateObligations(
        DENTAL_ENCOUNTER,
        ctx({ 'dental.habitsScreen': 'PRESENT', 'dental.mucosaExam': 'ABNORMALITY_FOUND' }),
      ).missing,
    ).toContain('dental.mucosaFindings');
    const habits = field('dental.habits').value;
    expect(
      valueProblem(habits, [
        { product: 'GUTKHA', status: 'CURRENT', perDay: 6, years: 12, quidSite: 'left buccal sulcus' },
      ]),
    ).toBeNull();
    expect(valueProblem(habits, [{ product: 'BIDI', status: 'CURRENT', perDay: 10, years: 5, quidSite: 'x' }])).toBe(
      'row 1: where the quid is kept does not apply here',
    );
    const mucosa = field('dental.mucosaFindings').value;
    expect(valueProblem(mucosa, [{ region: 'BUCCAL_MUCOSA', finding: 'SUBMUCOUS_FIBROSIS' }])).toBe(
      'row 1: side is required',
    );
  });

  it('swelling with trismus or dysphagia escalates (banner and a recorded action)', () => {
    const v = { 'dental.swelling': 'YES', 'dental.trismus': 'YES' };
    expect(evaluateObligations(DENTAL_ENCOUNTER, ctx(v)).missing).toContain('dental.escalation');
    expect(dentalAlerts(v, '2026-10-07')).toEqual([
      expect.objectContaining({ code: 'SPACE_INFECTION', severity: 'urgent' }),
    ]);
    const dys = { 'dental.swelling': 'YES', 'dental.dysphagia': 'YES' };
    expect(dentalAlerts(dys, '2026-10-07').map((a) => a.code)).toEqual(['SPACE_INFECTION']);
    expect(dentalAlerts({ 'dental.swelling': 'YES', 'dental.trismus': 'NO' }, '2026-10-07')).toEqual([]);
    expect(evaluateObligations(DENTAL_ENCOUNTER, ctx({ 'dental.swelling': 'YES' })).missing).not.toContain(
      'dental.escalation',
    );
  });

  it('medical flags surface their procedural consequences', () => {
    const codes = (v: Record<string, unknown>) => dentalAlerts(v, '2026-10-07').map((a) => a.code);
    expect(codes({ 'dental.cardiacEvent': 'YES', 'dental.cardiacEventDate': '2026-06-01' })).toEqual([
      'RECENT_CARDIAC_EVENT',
    ]);
    expect(codes({ 'dental.cardiacEvent': 'YES', 'dental.cardiacEventDate': '2025-12-01' })).toEqual([]);
    expect(codes({ 'dental.anticoagulant': 'YES', 'dental.inr': 3.6 })).toEqual(['INR_HIGH']);
    expect(codes({ 'dental.anticoagulant': 'YES', 'dental.inr': 3.5 })).toEqual([]);
    expect(codes({ 'dental.antiresorptive': 'YES', 'dental.radiotherapy': 'YES', 'dental.laAllergy': 'YES' })).toEqual([
      'MRONJ_RISK',
      'ORN_RISK',
      'LA_ALLERGY',
    ]);
    // Weight becomes required once local anaesthetic is recorded in the visit.
    expect(evaluateObligations(DENTAL_ENCOUNTER, ctx(dentalFacts(true))).missing).toContain('vitals.weight');
    expect(evaluateObligations(DENTAL_ENCOUNTER, ctx(dentalFacts(false))).missing).not.toContain('vitals.weight');
  });
});

const BASE: OdontogramContent = {
  dentition: 'PERMANENT',
  teeth: [
    {
      tooth: 16,
      items: [
        { surface: 'O_I', code: 'CARIES', state: 'EXISTING', icdas: 5, depth: 'INNER_DENTINE' },
        { surface: 'O_I', code: 'RESTORATION', state: 'PLANNED', material: 'COMPOSITE' },
      ],
    },
    {
      tooth: 36,
      items: [
        { code: 'RCT', state: 'EXISTING', quality: 'ADEQUATE' },
        { code: 'CROWN', state: 'PLANNED', material: 'ZIRCONIA' },
      ],
    },
    { tooth: 46, items: [{ code: 'MISSING', state: 'EXISTING', reason: 'CARIES' }] },
    { tooth: 48, items: [{ code: 'EXTRACTION', state: 'PLANNED' }], mobility: 1 },
  ],
};

describe('odontogram', () => {
  it('items carry the details their code needs and the states it may take', () => {
    expect(odontogramProblems(BASE)).toEqual([]);
    expect(itemProblem({ surface: 'O_I', code: 'CARIES', state: 'EXISTING' })).toBe(
      'Caries needs its ICDAS code (1–6)',
    );
    expect(itemProblem({ surface: 'M', code: 'CARIES', state: 'PLANNED', icdas: 3 })).toBe(
      'Caries is a finding — plan its treatment instead',
    );
    expect(itemProblem({ code: 'EXTRACTION', state: 'EXISTING' })).toBe('Extraction is planned or completed');
    expect(itemProblem({ code: 'CARIES', state: 'EXISTING', icdas: 2 })).toBe('Caries needs a surface');
    expect(itemProblem({ surface: 'M', code: 'CROWN', state: 'PLANNED', material: 'GOLD' })).toBe(
      'Crown is recorded on the whole tooth',
    );
    expect(itemProblem({ surface: 'M', code: 'RESTORATION', state: 'EXISTING', material: 'AMALGAM' })).toBe(
      'An existing restoration needs its condition',
    );
    expect(itemProblem({ code: 'RCT', state: 'COMPLETED' })).toBe('Root canal treatment needs the obturation quality');
    expect(
      odontogramProblems({
        dentition: 'PERMANENT',
        teeth: [
          { tooth: 55, items: [] },
          {
            tooth: 46,
            items: [
              { code: 'MISSING', state: 'EXISTING', reason: 'CARIES' },
              { surface: 'M', code: 'CARIES', state: 'EXISTING', icdas: 3 },
            ],
          },
        ],
      }),
    ).toEqual([
      'Tooth 55 is not part of the permanent dentition',
      'Tooth 46 is missing — only an implant or a pontic can be recorded on it',
    ]);
  });

  it('the next version is a new document: carrying forward never changes version N', () => {
    const n = structuredClone(BASE);
    const completed: OdontogramContent = structuredClone(BASE);
    (completed.teeth[0]?.items[1] as { state: string }).state = 'COMPLETED';
    (completed.teeth[3]?.items[0] as { state: string }).state = 'COMPLETED';
    const next = carryForward(completed);
    expect(BASE).toEqual(n);
    expect(next.teeth[0]?.items[1]).toEqual({
      surface: 'O_I',
      code: 'RESTORATION',
      state: 'EXISTING',
      material: 'COMPOSITE',
      condition: 'SATISFACTORY',
    });
    expect(next.teeth[3]?.items).toEqual([{ code: 'MISSING', state: 'EXISTING', reason: 'UNKNOWN' }]);
    expect(odontogramProblems(next)).toEqual([]);
    expect(plannedItems(BASE).map((p) => [p.tooth, p.item.code])).toEqual([
      [16, 'RESTORATION'],
      [36, 'CROWN'],
      [48, 'EXTRACTION'],
    ]);
  });

  it('diff lists exactly the teeth and surfaces that changed', () => {
    const [t16, t36, t46, t48] = structuredClone(BASE).teeth as [ChartTooth, ChartTooth, ChartTooth, ChartTooth];
    const after: OdontogramContent = {
      dentition: 'PERMANENT',
      teeth: [
        {
          ...t16,
          items: [
            t16.items[0] as ChartItem,
            { surface: 'O_I', code: 'RESTORATION', state: 'COMPLETED', material: 'COMPOSITE' },
          ],
        },
        { ...t36, items: [{ code: 'RCT', state: 'EXISTING', quality: 'ADEQUATE' }] },
        t46,
        { ...t48, mobility: 2 },
      ],
    };
    after.teeth.push({ tooth: 21, items: [{ surface: 'M', code: 'CARIES', state: 'EXISTING', icdas: 2 }] });
    expect(diffOdontograms(BASE, after)).toEqual([
      {
        tooth: 16,
        surface: 'O_I',
        code: 'RESTORATION',
        kind: 'changed',
        before: 'Restoration composite — occlusal / incisal (planned)',
        after: 'Restoration composite — occlusal / incisal (completed)',
      },
      { tooth: 21, surface: 'M', code: 'CARIES', kind: 'added', before: null, after: 'Caries ICDAS 2 — mesial' },
      { tooth: 36, surface: null, code: 'CROWN', kind: 'removed', before: 'Crown zirconia (planned)', after: null },
      { tooth: 48, surface: null, code: 'MOBILITY', kind: 'changed', before: 'Mobility 1', after: 'Mobility 2' },
    ]);
    expect(diffOdontograms(BASE, structuredClone(BASE))).toEqual([]);
    // Six items and the mobility of 48.
    expect(diffOdontograms(null, BASE)).toHaveLength(7);
  });
});

describe('periodontal chart (golden values)', () => {
  const chart: PerioChart = {
    teeth: [
      {
        tooth: 16,
        sites: {
          MB: { pd: 6, rec: 2, bop: true, plaque: true },
          B: { pd: 3, rec: 0, bop: false, plaque: true },
          DB: { pd: 5, rec: 1, bop: true },
          ML: { pd: 4, rec: 0 },
          L: { pd: 2, rec: 0 },
          DL: { pd: 3, rec: 1 },
        },
        mobility: 1,
        furcation: { B: 2 },
      },
      {
        tooth: 11,
        sites: {
          MB: { pd: 2, rec: 0 },
          B: { pd: 2, rec: -1 },
          DB: { pd: 2, rec: 0 },
          ML: { pd: 3, rec: 0, bop: true },
          L: { pd: 2, rec: 0 },
          DL: { pd: 2, rec: 0 },
        },
      },
      { tooth: 46, missing: true, sites: {} },
    ],
  };
  it('CAL = PD + recession; BOP %, plaque %, deep sites, sextants and worst interdental CAL', () => {
    expect(perioProblems(chart)).toEqual([]);
    const s = perioSummary(chart);
    expect(s.teethCharted).toBe(2);
    expect(s.sitesProbed).toBe(12);
    // 3 bleeding of 12 sites; 2 with plaque of 12.
    expect(s.bopPct).toBe(25);
    expect(s.plaquePct).toBe(16.7);
    expect([s.sitesPd4Plus, s.sitesPd6Plus]).toEqual([3, 1]);
    // 16 MB: 6 + 2 = 8 mm interdental.
    expect(s.worstInterdentalCalMm).toBe(8);
    expect(s.cal.find((c) => c.tooth === 11 && c.site === 'B')?.calMm).toBe(1);
    const s1 = s.sextants.find((x) => x.sextant === 'S1');
    expect(s1).toMatchObject({ teeth: 1, worstPdMm: 6, worstCalMm: 8, bleeding: true, furcation: true });
    expect(s.sextants.find((x) => x.sextant === 'S2')).toMatchObject({ teeth: 1, worstPdMm: 3, bleeding: true });
    expect(s.sextants.find((x) => x.sextant === 'S6')).toMatchObject({ teeth: 0, worstPdMm: null });
    expect(
      perioStageSuggestion({ worstInterdentalCalMm: 8, boneLossPercent: 40, teethLostToPeriodontitis: 1 }),
    ).toEqual({
      ok: true,
      value: 'III',
    });
  });
  it('furcation entrances, sextants and value ranges', () => {
    expect([furcationEntrances(16), furcationEntrances(14), furcationEntrances(36), furcationEntrances(11)]).toEqual([
      ['B', 'MP', 'DP'],
      ['MP', 'DP'],
      ['B', 'L'],
      [],
    ]);
    expect([
      sextantOf(18),
      sextantOf(13),
      sextantOf(23),
      sextantOf(24),
      sextantOf(34),
      sextantOf(43),
      sextantOf(44),
      sextantOf(85),
    ]).toEqual(['S1', 'S2', 'S2', 'S3', 'S4', 'S5', 'S6', 'S6']);
    expect(perioProblems({ teeth: [{ tooth: 11, sites: { B: { pd: 16 } }, furcation: { B: 1 } }] })).toEqual([
      'Tooth 11 B: probing depth is 0–15 mm',
      'Tooth 11 has no B furcation entrance',
    ]);
  });
});

describe('local anaesthetic (hard stop, no override)', () => {
  const la = (agentId: string, cartridges: number, cartridgeVolumeMl: number) => ({
    agentId: agentId as never,
    cartridges,
    cartridgeVolumeMl,
    technique: 'INFILTRATION' as const,
  });
  const check = (records: ReturnType<typeof la>[], kg: number) => {
    const r = laVisitCheck(records, kg);
    if ('error' in r) throw new Error(r.error);
    return r;
  };
  it('adult, with adrenaline: lidocaine 2 % 1:100,000 at 70 kg — max min(7 × 70, 500) = 490 mg', () => {
    expect(check([la('lidocaine_2_adrenaline', 11, 2.2)], 70)).toMatchObject({
      status: 'warning',
      combinedPercent: 98.8,
      agents: [{ totalMg: 484, maxMg: 490 }],
    });
    expect(check([la('lidocaine_2_adrenaline', 12, 2.2)], 70)).toMatchObject({
      status: 'hard_stop',
      combinedPercent: 107.8,
    });
  });
  it('adult, plain: lidocaine 2 % at 70 kg — max min(4.4 × 70, 300) = 300 mg', () => {
    expect(check([la('lidocaine_2_plain', 6, 2.2)], 70)).toMatchObject({
      status: 'warning',
      agents: [{ totalMg: 264, maxMg: 300 }],
    });
    expect(check([la('lidocaine_2_plain', 7, 2.2)], 70)).toMatchObject({ status: 'hard_stop' });
    expect(check([la('lidocaine_2_plain', 4, 2.2)], 70)).toMatchObject({ status: 'ok', combinedPercent: 58.7 });
  });
  it('child, with adrenaline: articaine 4 % at 20 kg — 7 × 20 = 140 mg', () => {
    expect(check([la('articaine_4_adrenaline', 2, 1.7)], 20)).toMatchObject({
      status: 'warning',
      agents: [{ totalMg: 136, maxMg: 140 }],
    });
    expect(check([la('articaine_4_adrenaline', 3, 1.7)], 20)).toMatchObject({ status: 'hard_stop' });
  });
  it('child, plain: mepivacaine 3 % at 20 kg — 6.6 × 20 = 132 mg', () => {
    expect(check([la('mepivacaine_3_plain', 2, 1.8)], 20)).toMatchObject({
      status: 'warning',
      agents: [{ totalMg: 108, maxMg: 132 }],
    });
    expect(check([la('mepivacaine_3_plain', 3, 1.8)], 20)).toMatchObject({ status: 'hard_stop' });
  });
  it('agents in one visit combine as fractions of their maxima', () => {
    // 220 / 490 = 44.9 % and 272 / 490 = 55.5 % → 100.4 %: each below, together above.
    const r = check([la('lidocaine_2_adrenaline', 5, 2.2), la('articaine_4_adrenaline', 4, 1.7)], 70);
    expect(r.agents.map((a) => a.percentOfMax)).toEqual([44.9, 55.5]);
    expect(r).toMatchObject({ status: 'hard_stop', combinedPercent: 100.4 });
  });
});

describe('procedures', () => {
  const base = (over: Partial<ProcedureRecord> = {}): ProcedureRecord => ({
    type: 'RESTORATION',
    teeth: [16],
    surfaces: ['O_I'],
    operator: 'Dr Synthetic',
    consentReference: 'CF-0001',
    detail: { material: 'COMPOSITE' },
    ...over,
  });
  it('core fields and only the fields of the type', () => {
    expect(procedureProblems(base())).toEqual([]);
    expect(procedureProblems(base({ surfaces: [] }))).toEqual(['A restoration needs its surfaces']);
    expect(procedureProblems(base({ consentReference: ' ' }))).toEqual(['Record the consent reference']);
    expect(procedureProblems(base({ detail: { material: 'COMPOSITE', torqueNcm: 35 } }))).toEqual([
      'torqueNcm does not belong to restoration',
    ]);
    expect(
      procedureProblems(
        base({ type: 'BRIDGE', surfaces: undefined, detail: { stage: 'PREPARATION', material: 'ZIRCONIA' } }),
      ),
    ).toEqual(['Abutment teeth is required', 'Pontic teeth is required']);
    expect(
      procedureProblems(base({ type: 'EXTRACTION', teeth: [], surfaces: undefined, detail: { technique: 'SIMPLE' } })),
    ).toEqual(['Choose the tooth or teeth']);
    expect(
      procedureProblems(
        base({
          la: {
            agentId: 'lidocaine_2_adrenaline',
            cartridges: 2,
            cartridgeVolumeMl: 0.2,
            technique: 'NERVE_BLOCK',
            adrenalineRatio: '1 in 100000',
          },
        }),
      ),
    ).toEqual([
      'Cartridge volume is 0.5–5 mL (as printed on the cartridge)',
      'Adrenaline ratio is written like 1:100,000',
    ]);
  });
});

describe('tooth names', () => {
  it('names every tooth in words (for screen readers and Palmer glyphs)', () => {
    expect([toothName(16), toothName(21), toothName(38), toothName(75), toothName(19)]).toEqual([
      'upper right first molar',
      'upper left central incisor',
      'lower left third molar',
      'lower left primary second molar',
      null,
    ]);
    expect(new Set(FDI_TEETH.map(toothName)).size).toBe(52);
  });
});
