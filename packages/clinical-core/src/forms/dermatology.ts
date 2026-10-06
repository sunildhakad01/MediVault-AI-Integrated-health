import { eq, isIn, type Rule } from '../fields/rules.ts';
import type { FieldDefinition, FormDefinition, Obligation, ValueSpec } from '../fields/types.ts';
import {
  BEDSIDE_SIGNS,
  PREGNANCY_STATUS,
  REPRODUCTIVE_POTENTIAL,
  SIGN_RESULTS,
  ADVICE_SECTIONS,
  BIOPSY_TYPES,
  FOLLOW_UP_SCORES,
  MASI_AREAS,
  PROCEDURES,
  REGION_IDS,
  UNPAIRED_REGIONS,
  VASI_DEPIGMENTATION,
  VASI_REGIONS,
  type ScoreContext,
} from '../derm/model.ts';
import { SIDES } from '../diagrams/engine.ts';
import { GENERAL_ENCOUNTER } from './general.ts';

// DERMATOLOGY workspace encounter form (brief §7.2). Lesions are not fields: each lesion is a
// record with an id that stays the same across visits, observed once per visit on the body
// map (and photographed against that id). Scores are offered by diagnosis context — the API
// and the screen add `derm.contexts` (from the visit's diagnoses) to the rule facts — and are
// computed (P2) from their grids. "Not tested" bedside signs stay "not tested".

const shared = (id: string, patch: Partial<FieldDefinition> = {}): FieldDefinition => {
  const f = GENERAL_ENCOUNTER.fields.find((x) => x.id === id);
  if (!f) throw new Error(`dermatology form: no shared field ${id}`);
  return { ...f, ...patch };
};

const d = (
  id: string,
  label: string,
  section: string,
  value: ValueSpec,
  obligation: Obligation,
  extra: Partial<FieldDefinition> = {},
): FieldDefinition => ({
  id: `derm.${id}`,
  label,
  workspace: 'DERMATOLOGY',
  section,
  control:
    value.type === 'number'
      ? 'number-unit'
      : value.type === 'multi'
        ? 'chips'
        : value.type === 'enum'
          ? 'segmented'
          : value.type === 'boolean'
            ? 'toggle'
            : value.type === 'tri-state'
              ? 'tri-state'
              : value.type === 'rows'
                ? 'rows'
                : value.type === 'diagram'
                  ? 'diagram'
                  : 'free-text',
  value,
  obligation,
  provenance:
    value.type === 'enum' || value.type === 'multi' || value.type === 'boolean' || value.type === 'tri-state'
      ? 'P5_SELECTED'
      : 'P6_AUTHORED',
  storage:
    value.type === 'number' && !extra.computed
      ? { kind: 'observation', code: `LOCAL:derm.${id}` }
      : { kind: 'json', table: 'encounter_sections', path: `derm.${id}`, schemaVersion: 1 },
  editable: true,
  ...extra,
});
const score = (
  id: string,
  label: string,
  calc: string,
  unit: string,
  min: number,
  max: number,
  context: ScoreContext[],
) =>
  ({
    ...d(id, label, 'scores', { type: 'number', min, max }, 'O', {
      unit,
      computed: calc,
      provenance: 'P2_COMPUTED',
      provenanceSource: `calc:${calc}@1`,
      editable: false,
      visibility: inContext(...context),
    }),
    storage: { kind: 'observation', code: `LOCAL:derm.${id}` },
  }) as FieldDefinition;
const txt = (max: number): ValueSpec => ({ type: 'text', maxLength: max });
const NEW: Rule = eq('encounter.type', 'NEW');
const inContext = (...c: ScoreContext[]): Rule => isIn('derm.contexts', c);
const AREAS = ['HEAD', 'UPPER_LIMBS', 'TRUNK', 'LOWER_LIMBS'] as const;
const grade = (max: number) => ({ type: 'number' as const, min: 0, max, integer: true });

export const DERM_ENCOUNTER: FormDefinition = {
  id: 'derm.encounter',
  version: 1,
  workspace: 'DERMATOLOGY',
  fields: [
    // ── intake ──
    shared('core.complaint', { label: 'Presenting complaint', section: 'intake' }),
    shared('core.complaint.durationDays', { section: 'intake', obligation: 'M' }),
    d('complaintSite', 'Where it is (body map)', 'intake', { type: 'diagram', diagram: 'derm.bodymap' }, 'C', {
      condition: NEW,
      helpText: 'Pin the site on the map — never free text',
    }),
    d('onset', 'Onset', 'intake', { type: 'enum', values: ['SUDDEN', 'GRADUAL'] }, 'R'),
    d(
      'progression',
      'Progression',
      'intake',
      { type: 'enum', values: ['SPREADING', 'STABLE', 'IMPROVING', 'FLUCTUATING'] },
      'R',
    ),
    d('recurrence', 'Recurrent', 'intake', { type: 'tri-state' }, 'R'),
    d('itch', 'Itch', 'intake', { type: 'boolean' }, 'R'),
    d('itchNrs', 'Itch (0–10)', 'intake', { type: 'number', min: 0, max: 10, integer: true }, 'C', {
      unit: '{score}',
      control: 'nrs',
      condition: eq('derm.itch', true),
    }),
    d('pain', 'Pain', 'intake', { type: 'tri-state' }, 'R'),
    d('previousDiagnosis', 'Previous diagnosis', 'intake', txt(300), 'R'),
    d('previousTreatment', 'Previous treatment and response', 'intake', txt(1000), 'R'),
    d('photosensitivity', 'Photosensitivity', 'intake', { type: 'tri-state' }, 'R'),
    d('sunExposureHours', 'Sun exposure', 'intake', { type: 'number', min: 0, max: 24 }, 'O', { unit: 'h/d' }),
    d('sunscreen', 'Uses sunscreen', 'intake', { type: 'enum', values: ['NEVER', 'SOMETIMES', 'DAILY'] }, 'O'),
    d('occupationalExposure', 'Occupational exposure', 'intake', txt(300), 'R'),
    d('hobbyContactants', 'Hobby contactants', 'intake', txt(300), 'O'),
    d('wetWork', 'Wet work', 'intake', { type: 'tri-state' }, 'R'),
    d(
      'topicalSteroids',
      'Topical steroid history',
      'intake',
      {
        type: 'rows',
        maxRows: 10,
        columns: [
          { id: 'agent', label: 'Agent', value: { type: 'text', maxLength: 120 }, required: true },
          {
            id: 'potency',
            label: 'Potency class',
            value: { type: 'enum', values: ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'UNKNOWN'] },
            required: true,
          },
          { id: 'duration', label: 'How long', value: { type: 'text', maxLength: 60 } },
          {
            id: 'source',
            label: 'Source',
            value: { type: 'enum', values: ['PRESCRIBED', 'OVER_THE_COUNTER', 'COMBINATION_CREAM', 'UNKNOWN'] },
            required: true,
          },
        ],
      },
      'R',
      { helpText: 'Include over-the-counter and combination creams' },
    ),
    d('phototherapyReceived', 'Has had phototherapy', 'intake', { type: 'boolean' }, 'R'),
    d(
      'phototherapyHistory',
      'Phototherapy history',
      'intake',
      {
        type: 'rows',
        maxRows: 10,
        columns: [
          {
            id: 'type',
            label: 'Type',
            value: { type: 'enum', values: ['NB_UVB', 'PUVA', 'UVA1', 'EXCIMER', 'OTHER'] },
            required: true,
          },
          { id: 'sessions', label: 'Sessions', value: { type: 'number', min: 1, max: 1000, integer: true } },
          {
            id: 'cumulativeJcm2',
            label: 'Cumulative dose',
            unit: 'J/cm2',
            value: { type: 'number', min: 0, max: 100000 },
          },
        ],
      },
      'C',
      { condition: eq('derm.phototherapyReceived', true) },
    ),
    d('biologicReceived', 'Has had biologics', 'intake', { type: 'boolean' }, 'R'),
    d('biologicHistory', 'Biologic history and reason for switching', 'intake', txt(1000), 'C', {
      condition: eq('derm.biologicReceived', true),
    }),
    d('koebner', 'Koebner phenomenon', 'intake', { type: 'tri-state' }, 'O'),
    d('jointSymptoms', 'Joint symptoms (psoriatic arthritis screen)', 'intake', { type: 'tri-state' }, 'C', {
      condition: inContext('PSORIASIS'),
    }),
    // ── examination ──
    d(
      'bedsideSigns',
      'Bedside signs',
      'examination',
      {
        type: 'rows',
        maxRows: 12,
        unique: ['sign', 'otherName'],
        columns: [
          { id: 'sign', label: 'Sign', value: { type: 'enum', values: BEDSIDE_SIGNS }, required: true },
          {
            id: 'otherName',
            label: 'Sign name',
            value: { type: 'text', maxLength: 60 },
            requiredWhen: { column: 'sign', values: ['OTHER'] },
            forbiddenWhen: { column: 'sign', values: BEDSIDE_SIGNS.filter((s) => s !== 'OTHER') },
          },
          { id: 'result', label: 'Result', value: { type: 'enum', values: SIGN_RESULTS }, required: true },
        ],
      },
      'R',
      { helpText: '"Not tested" is recorded as not tested, never as negative' },
    ),
    d('examinationNotes', 'Examination notes', 'examination', txt(2000), 'R'),
    // ── scores (offered by diagnosis context, computed) ──
    d(
      'pasiGrid',
      'PASI grading',
      'scores',
      {
        type: 'rows',
        maxRows: 4,
        unique: ['area'],
        columns: [
          { id: 'area', label: 'Body area', value: { type: 'enum', values: AREAS }, required: true },
          { id: 'erythema', label: 'Erythema (0–4)', value: grade(4), required: true },
          { id: 'induration', label: 'Induration (0–4)', value: grade(4), required: true },
          { id: 'desquamation', label: 'Desquamation (0–4)', value: grade(4), required: true },
          {
            id: 'areaPct',
            label: 'Area involved',
            unit: '%',
            value: { type: 'number', min: 0, max: 100 },
            required: true,
          },
        ],
      },
      'O',
      { visibility: inContext('PSORIASIS'), helpText: 'All four body areas (use 0 where uninvolved)' },
    ),
    score('pasi', 'PASI', 'pasi', '{score}', 0, 72, ['PSORIASIS']),
    d(
      'easiGrid',
      'EASI grading',
      'scores',
      {
        type: 'rows',
        maxRows: 4,
        unique: ['area'],
        columns: [
          { id: 'area', label: 'Body area', value: { type: 'enum', values: AREAS }, required: true },
          { id: 'erythema', label: 'Erythema (0–3)', value: grade(3), required: true },
          { id: 'oedema', label: 'Oedema / papulation (0–3)', value: grade(3), required: true },
          { id: 'excoriation', label: 'Excoriation (0–3)', value: grade(3), required: true },
          { id: 'lichenification', label: 'Lichenification (0–3)', value: grade(3), required: true },
          {
            id: 'areaPct',
            label: 'Area involved',
            unit: '%',
            value: { type: 'number', min: 0, max: 100 },
            required: true,
          },
        ],
      },
      'O',
      { visibility: inContext('ATOPIC_DERMATITIS') },
    ),
    score('easi', 'EASI', 'easi', '{score}', 0, 72, ['ATOPIC_DERMATITIS']),
    d('scoradExtent', 'SCORAD — extent (% BSA)', 'scores', { type: 'number', min: 0, max: 100 }, 'O', {
      unit: '%',
      visibility: inContext('ATOPIC_DERMATITIS'),
    }),
    ...(['Erythema', 'Oedema', 'Oozing', 'Excoriation', 'Lichenification', 'Dryness'] as const).map((n) =>
      d(`scorad${n}`, `SCORAD — ${n.toLowerCase()} (0–3)`, 'scores', grade(3), 'O', {
        unit: '{score}',
        visibility: inContext('ATOPIC_DERMATITIS'),
      }),
    ),
    d('scoradItch', 'SCORAD — itch (0–10)', 'scores', { type: 'number', min: 0, max: 10 }, 'O', {
      unit: '{score}',
      visibility: inContext('ATOPIC_DERMATITIS'),
    }),
    d('scoradSleep', 'SCORAD — sleeplessness (0–10)', 'scores', { type: 'number', min: 0, max: 10 }, 'O', {
      unit: '{score}',
      visibility: inContext('ATOPIC_DERMATITIS'),
    }),
    score('scorad', 'SCORAD', 'scorad', '{score}', 0, 103, ['ATOPIC_DERMATITIS']),
    d('bsaPalms', 'Involved area (patient’s palms)', 'scores', { type: 'number', min: 0, max: 100 }, 'O', {
      unit: '{palms}',
      helpText: 'One palm with fingers ≈ 1 % body surface',
    }),
    {
      ...d('bsa', 'Body surface area involved', 'scores', { type: 'number', min: 0, max: 100 }, 'O', {
        unit: '%',
        computed: 'bsa_palm',
        provenance: 'P2_COMPUTED',
        provenanceSource: 'calc:bsa_palm@1',
        editable: false,
      }),
      storage: { kind: 'observation', code: 'LOCAL:derm.bsa' },
    } as FieldDefinition,
    d('ihs4Nodules', 'IHS4 — nodules', 'scores', { type: 'number', min: 0, max: 500, integer: true }, 'O', {
      visibility: inContext('HIDRADENITIS'),
    }),
    d('ihs4Abscesses', 'IHS4 — abscesses', 'scores', { type: 'number', min: 0, max: 500, integer: true }, 'O', {
      visibility: inContext('HIDRADENITIS'),
    }),
    d('ihs4Tunnels', 'IHS4 — draining tunnels', 'scores', { type: 'number', min: 0, max: 500, integer: true }, 'O', {
      visibility: inContext('HIDRADENITIS'),
    }),
    score('ihs4', 'IHS4', 'ihs4', '{score}', 0, 3500, ['HIDRADENITIS']),
    ...(['Vertex', 'Right', 'Left', 'Posterior'] as const).map((q) =>
      d(`salt${q}`, `SALT — hair loss, ${q.toLowerCase()}`, 'scores', { type: 'number', min: 0, max: 100 }, 'O', {
        unit: '%',
        visibility: inContext('ALOPECIA_AREATA'),
      }),
    ),
    score('salt', 'SALT', 'salt', '%', 0, 100, ['ALOPECIA_AREATA']),
    d(
      'napsiGrid',
      'NAPSI (per nail)',
      'scores',
      {
        type: 'rows',
        maxRows: 20,
        unique: ['nail'],
        columns: [
          { id: 'nail', label: 'Nail', value: { type: 'text', maxLength: 20 }, required: true },
          { id: 'matrix', label: 'Matrix quadrants (0–4)', value: grade(4), required: true },
          { id: 'bed', label: 'Bed quadrants (0–4)', value: grade(4), required: true },
        ],
      },
      'O',
      { visibility: inContext('PSORIASIS') },
    ),
    score('napsi', 'NAPSI', 'napsi', '{score}', 0, 160, ['PSORIASIS']),
    d(
      'vasiGrid',
      'VASI (per region)',
      'scores',
      {
        type: 'rows',
        maxRows: 6,
        unique: ['region'],
        columns: [
          { id: 'region', label: 'Region', value: { type: 'enum', values: VASI_REGIONS }, required: true },
          {
            id: 'handUnits',
            label: 'Hand units involved',
            value: { type: 'number', min: 0, max: 100 },
            required: true,
          },
          {
            id: 'depigmentation',
            label: 'Depigmentation (fraction)',
            value: { type: 'enum', values: VASI_DEPIGMENTATION },
            required: true,
          },
        ],
      },
      'O',
      { visibility: inContext('VITILIGO'), helpText: 'One hand unit (palm with fingers) ≈ 1 % body surface' },
    ),
    score('vasi', 'VASI', 'vasi', '{score}', 0, 100, ['VITILIGO']),
    ...MASI_AREAS.flatMap(([k, label]) => [
      d(`masi${k}Area`, `MASI — ${label} area (0–6)`, 'scores', grade(6), 'O', {
        unit: '{score}',
        visibility: inContext('MELASMA'),
      }),
      d(`masi${k}Darkness`, `MASI — ${label} darkness (0–4)`, 'scores', grade(4), 'O', {
        unit: '{score}',
        visibility: inContext('MELASMA'),
      }),
      d(`masi${k}Homogeneity`, `MASI — ${label} homogeneity (0–4)`, 'scores', grade(4), 'O', {
        unit: '{score}',
        visibility: inContext('MELASMA'),
        helpText: 'Not used by mMASI',
      }),
    ]),
    score('masi', 'MASI', 'masi', '{score}', 0, 48, ['MELASMA']),
    score('mmasi', 'mMASI', 'mmasi', '{score}', 0, 24, ['MELASMA']),
    // ── procedure (if any) ──
    d(
      'procedures',
      'Procedures done today',
      'procedure',
      {
        type: 'rows',
        maxRows: 10,
        columns: [
          { id: 'type', label: 'Procedure', value: { type: 'enum', values: PROCEDURES }, required: true },
          { id: 'region', label: 'Site', value: { type: 'enum', values: REGION_IDS }, required: true },
          {
            id: 'side',
            label: 'Side',
            value: { type: 'enum', values: SIDES },
            requiredUnless: { column: 'region', values: UNPAIRED_REGIONS },
            forbiddenWhen: { column: 'region', values: UNPAIRED_REGIONS },
          },
          {
            id: 'agent',
            label: 'Agent and strength',
            value: { type: 'text', maxLength: 120 },
            requiredWhen: { column: 'type', values: ['CHEMICAL_PEEL', 'INTRALESIONAL_INJECTION'] },
          },
          {
            id: 'parameters',
            label: 'Parameters',
            value: { type: 'text', maxLength: 200 },
            requiredWhen: { column: 'type', values: ['LASER', 'CRYOTHERAPY'] },
          },
          {
            id: 'biopsyType',
            label: 'Biopsy type',
            value: { type: 'enum', values: BIOPSY_TYPES },
            requiredWhen: { column: 'type', values: ['BIOPSY'] },
            forbiddenWhen: { column: 'type', values: PROCEDURES.filter((p) => p !== 'BIOPSY') },
          },
          { id: 'notes', label: 'Notes', value: { type: 'text', maxLength: 300 } },
        ],
      },
      'O',
      { helpText: 'Agent and strength for peels and injections; settings for laser and cryotherapy' },
    ),
    // ── diagnosis and plan ──
    shared('core.impression', { label: 'Clinical impression' }),
    shared('core.diagnoses', { obligation: 'M', helpText: 'Primary required; differentials ranked' }),
    shared('core.plan'),
    shared('core.followUp', { obligation: 'R' }),
    d('followUpScores', 'Scores to reassess at follow-up', 'plan', { type: 'multi', values: FOLLOW_UP_SCORES }, 'O'),
    d('followUpPhotos', 'Photographs planned at follow-up', 'plan', { type: 'boolean' }, 'O'),
    d('followUpInvestigations', 'Investigations before follow-up', 'plan', txt(500), 'O'),
    // ── systemic treatment requirements (isotretinoin) ──
    shared('vitals.weight', {
      section: 'systemic',
      obligation: 'O',
      condition: undefined,
      helpText: 'Needed for weight-based systemic doses (isotretinoin)',
    }),
    d(
      'reproductivePotential',
      'Of reproductive potential',
      'systemic',
      { type: 'enum', values: REPRODUCTIVE_POTENTIAL },
      'O',
    ),
    d('pregnancyStatus', 'Pregnancy status', 'systemic', { type: 'enum', values: PREGNANCY_STATUS }, 'C', {
      condition: eq('derm.reproductivePotential', 'YES'),
    }),
    d(
      'isotretinoinLabsConfirmed',
      'Baseline laboratory tests reviewed (isotretinoin)',
      'systemic',
      { type: 'boolean' },
      'O',
    ),
    d('isotretinoinLabs', 'Which tests and results', 'systemic', txt(500), 'C', {
      condition: eq('derm.isotretinoinLabsConfirmed', true),
    }),
    // ── patient instructions printed on the Dermatology Rx ──
    ...ADVICE_SECTIONS.map(([k, label]) => d(`advice.${k}`, label, 'advice', txt(500), 'R')),
  ],
};

/** Facts the rules read besides the form's own fields (screen and API alike). */
export const dermFacts = (contexts: readonly ScoreContext[]): Record<string, unknown> => ({
  'derm.contexts': [...contexts],
});
