// Physiotherapy vocabularies (brief §7.5). Anatomical joints, planes of movement and the
// standard grading scales (Oxford / MRC manual muscle testing with +/−, Modified Ashworth,
// deep-tendon reflexes 0–4+). No normative ranges are stored: values are what was measured.

/** Joint → movements measured by goniometry. Axial joints have no side. */
export const JOINTS = {
  cervical: {
    label: 'Cervical spine',
    axial: true,
    movements: [
      'flexion',
      'extension',
      'lateral_flexion_left',
      'lateral_flexion_right',
      'rotation_left',
      'rotation_right',
    ],
  },
  thoracolumbar: {
    label: 'Thoracolumbar spine',
    axial: true,
    movements: [
      'flexion',
      'extension',
      'lateral_flexion_left',
      'lateral_flexion_right',
      'rotation_left',
      'rotation_right',
    ],
  },
  shoulder: {
    label: 'Shoulder',
    axial: false,
    movements: [
      'flexion',
      'extension',
      'abduction',
      'adduction',
      'internal_rotation',
      'external_rotation',
      'horizontal_abduction',
      'horizontal_adduction',
    ],
  },
  elbow: { label: 'Elbow', axial: false, movements: ['flexion', 'extension'] },
  forearm: { label: 'Forearm', axial: false, movements: ['pronation', 'supination'] },
  wrist: { label: 'Wrist', axial: false, movements: ['flexion', 'extension', 'radial_deviation', 'ulnar_deviation'] },
  hip: {
    label: 'Hip',
    axial: false,
    movements: ['flexion', 'extension', 'abduction', 'adduction', 'internal_rotation', 'external_rotation'],
  },
  knee: { label: 'Knee', axial: false, movements: ['flexion', 'extension'] },
  ankle: { label: 'Ankle', axial: false, movements: ['dorsiflexion', 'plantarflexion', 'inversion', 'eversion'] },
} as const;
export type Joint = keyof typeof JOINTS;
export const JOINT_IDS = Object.keys(JOINTS) as Joint[];
export const AXIAL_JOINTS = JOINT_IDS.filter((j) => JOINTS[j].axial);
export const MOVEMENTS = [...new Set(JOINT_IDS.flatMap((j) => JOINTS[j].movements as readonly string[]))];

export const LIMB_SIDES = ['LEFT', 'RIGHT'] as const;
export const END_FEELS = ['NORMAL', 'HARD', 'FIRM', 'SOFT', 'EMPTY', 'SPRINGY', 'SPASM'] as const;

export const MUSCLE_GROUPS = [
  'shoulder_flexors',
  'shoulder_extensors',
  'shoulder_abductors',
  'shoulder_internal_rotators',
  'shoulder_external_rotators',
  'elbow_flexors',
  'elbow_extensors',
  'wrist_flexors',
  'wrist_extensors',
  'grip',
  'hip_flexors',
  'hip_extensors',
  'hip_abductors',
  'hip_adductors',
  'knee_flexors',
  'knee_extensors',
  'ankle_dorsiflexors',
  'ankle_plantarflexors',
  'trunk_flexors',
  'trunk_extensors',
] as const;
export const AXIAL_MUSCLE_GROUPS = ['trunk_flexors', 'trunk_extensors'] as const;

/** Oxford / MRC manual muscle testing grades with +/−. */
export const MMT_GRADES = ['0', '1', '2-', '2', '2+', '3-', '3', '3+', '4-', '4', '4+', '5'] as const;
export type MmtGrade = (typeof MMT_GRADES)[number];
/** Grade on a number line for trend charts: "4-" → 3.67, "4+" → 4.33. */
export function mmtNumeric(g: string): number | null {
  if (!MMT_GRADES.includes(g as MmtGrade)) return null;
  const base = Number(g[0]);
  return g.endsWith('+') ? base + 1 / 3 : g.endsWith('-') ? base - 1 / 3 : base;
}

/** Modified Ashworth Scale grades. */
export const MAS_GRADES = ['0', '1', '1+', '2', '3', '4'] as const;
/** Deep-tendon reflex grades. */
export const REFLEX_GRADES = ['0', '1+', '2+', '3+', '4+'] as const;
export const REFLEXES = ['biceps', 'brachioradialis', 'triceps', 'patellar', 'achilles'] as const;
export const DERMATOMES = ['C4', 'C5', 'C6', 'C7', 'C8', 'T1', 'L2', 'L3', 'L4', 'L5', 'S1', 'S2'] as const;
export const SENSATION = ['NORMAL', 'REDUCED', 'ABSENT', 'INCREASED'] as const;

export const SPECIAL_TEST_REGIONS = [
  'cervical',
  'shoulder',
  'elbow',
  'wrist_hand',
  'thoracolumbar',
  'sacroiliac',
  'hip',
  'knee',
  'ankle_foot',
] as const;
export const SPECIAL_TEST_RESULTS = ['POSITIVE', 'NEGATIVE', 'INCONCLUSIVE'] as const;

/** Precautions & contraindications checklist (hard-coded, brief §7.5 intake). */
export const PRECAUTIONS = [
  'NONE',
  'WEIGHT_BEARING',
  'ROM_RESTRICTION',
  'SPINAL',
  'STERNAL',
  'FRACTURE_RISK_OSTEOPOROSIS',
  'BONE_METASTASES',
  'DVT_RISK',
  'DVT_ACTIVE',
  'RECENT_GRAFT',
] as const;
export type Precaution = (typeof PRECAUTIONS)[number];
export const WEIGHT_BEARING = ['NWB', 'TTWB', 'PWB', 'WBAT', 'FWB'] as const;
/** Weight-bearing statuses that restrict loading. */
export const RESTRICTED_WEIGHT_BEARING = ['NWB', 'TTWB', 'PWB'] as const;
export const PRECAUTION_REGIONS = [
  'cervical',
  'thoracic',
  'lumbar',
  'shoulder',
  'elbow',
  'wrist_hand',
  'hip',
  'knee',
  'ankle_foot',
  'chest',
  'upper_limb',
  'lower_limb',
] as const;

/** Red-flag screen (brief §7.5): any positive escalates and blocks plan publication. */
export const RED_FLAGS = [
  'caudaEquina',
  'cordCompression',
  'fracture',
  'infection',
  'malignancy',
  'inflammatory',
] as const;
export type RedFlag = (typeof RED_FLAGS)[number];
export const RED_FLAG_LABELS: Record<RedFlag, string> = {
  caudaEquina: 'Cauda equina syndrome suspected',
  cordCompression: 'Spinal cord compression suspected',
  fracture: 'Fracture suspected',
  infection: 'Infection suspected',
  malignancy: 'Malignancy suspected',
  inflammatory: 'Inflammatory condition suspected',
};
/** What the clinician decided after a positive red flag. HOLD keeps the plan blocked. */
export const RED_FLAG_DECISIONS = [
  'REFERRED_HOLD_TREATMENT',
  'REFERRED_CONTINUE_WITH_PRECAUTIONS',
  'CLEARED_AFTER_ASSESSMENT',
] as const;
export type RedFlagDecision = (typeof RED_FLAG_DECISIONS)[number];

export const YELLOW_FLAGS = [
  'FEAR_AVOIDANCE',
  'CATASTROPHISING',
  'COMPENSATION_LITIGATION',
  'LOW_SELF_EFFICACY',
  'LOW_MOOD',
  'POOR_SOCIAL_SUPPORT',
] as const;

export const MODALITIES = [
  'TENS',
  'IFT',
  'ULTRASOUND',
  'HEAT',
  'COLD',
  'TRACTION',
  'SWD',
  'LASER',
  'EMS',
  'OTHER',
] as const;
export type Modality = (typeof MODALITIES)[number];

export const EXERCISE_REGIONS = [
  'cervical',
  'thoracic',
  'lumbar',
  'shoulder',
  'elbow',
  'wrist_hand',
  'hip',
  'knee',
  'ankle_foot',
  'core',
  'whole_body',
] as const;
export type ExerciseRegion = (typeof EXERCISE_REGIONS)[number];
export const EXERCISE_CATEGORIES = [
  'ROM',
  'STRETCHING',
  'STRENGTHENING',
  'BALANCE',
  'GAIT',
  'FUNCTIONAL',
  'NEURO',
  'AEROBIC',
] as const;
export type ExerciseCategory = (typeof EXERCISE_CATEGORIES)[number];
/** What an exercise loads; precautions are checked against these (brief §7.5). */
export const LOAD_TAGS = [
  'UPPER_LIMB_LOAD',
  'OVERHEAD',
  'LOWER_LIMB_WEIGHT_BEARING',
  'HIGH_IMPACT',
  'SPINAL_FLEXION',
  'SPINAL_ROTATION',
  'SPINAL_EXTENSION',
  'LIFTING',
  'RESISTANCE',
  'END_RANGE_STRETCH',
] as const;
export type LoadTag = (typeof LOAD_TAGS)[number];

export const ASSISTANCE_LEVELS = ['INDEPENDENT', 'SUPERVISION', 'MINIMAL', 'MODERATE', 'MAXIMAL', 'DEPENDENT'] as const;
export const WALKING_AIDS = [
  'NONE',
  'STICK',
  'CRUTCHES',
  'ELBOW_CRUTCHES',
  'WALKER',
  'ROLLATOR',
  'WHEELCHAIR',
  'OTHER',
] as const;
