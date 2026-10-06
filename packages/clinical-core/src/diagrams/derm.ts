import type { DiagramConfig, DiagramRegion } from './engine.ts';

// Full-body dermatology map (brief §7.0.7, §7.2): anterior and posterior views with scalp,
// face, hands, feet, nails, oral and genital insets. The genital view is hidden by default and
// opened deliberately (and its photographs need explicit media consent). SNOMED bindings are
// null until the terminology importer fills them. Each region also belongs to one of the four
// PASI / EASI body areas (head-neck, upper limbs, trunk, lower limbs) or to none (mucosa).

export type BodyArea = 'head' | 'upperLimbs' | 'trunk' | 'lowerLimbs';

interface DermRegion extends DiagramRegion {
  area: BodyArea | null;
}
const r = (
  id: string,
  label: string,
  views: readonly string[],
  paired: boolean,
  area: BodyArea | null,
): DermRegion => ({
  id,
  label,
  views,
  paired,
  snomed: null,
  area,
});

const REGIONS: readonly DermRegion[] = [
  r('scalp', 'Scalp', ['scalp', 'anterior', 'posterior'], false, 'head'),
  r('face', 'Face', ['face', 'anterior'], false, 'head'),
  r('ear', 'Ear', ['face'], true, 'head'),
  r('neck', 'Neck', ['anterior', 'posterior'], false, 'head'),
  r('chest', 'Chest', ['anterior'], false, 'trunk'),
  r('abdomen', 'Abdomen', ['anterior'], false, 'trunk'),
  r('axilla', 'Axilla', ['anterior'], true, 'trunk'),
  r('upper_back', 'Upper back', ['posterior'], false, 'trunk'),
  r('lower_back', 'Lower back', ['posterior'], false, 'trunk'),
  r('groin', 'Groin', ['anterior'], true, 'trunk'),
  r('genital', 'Genital region', ['genital'], false, 'trunk'),
  r('upper_arm', 'Upper arm', ['anterior', 'posterior'], true, 'upperLimbs'),
  r('forearm', 'Forearm', ['anterior', 'posterior'], true, 'upperLimbs'),
  r('hand_dorsum', 'Back of hand', ['hands', 'posterior'], true, 'upperLimbs'),
  r('palm', 'Palm', ['hands', 'anterior'], true, 'upperLimbs'),
  r('fingernail', 'Fingernails', ['nails'], true, 'upperLimbs'),
  r('buttock', 'Buttock', ['posterior'], true, 'lowerLimbs'),
  r('thigh', 'Thigh', ['anterior', 'posterior'], true, 'lowerLimbs'),
  r('lower_leg', 'Lower leg', ['anterior', 'posterior'], true, 'lowerLimbs'),
  r('foot_dorsum', 'Top of foot', ['feet', 'anterior'], true, 'lowerLimbs'),
  r('sole', 'Sole', ['feet', 'posterior'], true, 'lowerLimbs'),
  r('toenail', 'Toenails', ['nails'], true, 'lowerLimbs'),
  r('lips', 'Lips', ['oral', 'face'], false, null),
  r('oral_mucosa', 'Oral mucosa', ['oral'], false, null),
];

export const DERM_MAP: DiagramConfig = {
  id: 'derm.bodymap',
  version: 1,
  label: 'Dermatology body map',
  views: [
    { id: 'anterior', label: 'Front' },
    { id: 'posterior', label: 'Back' },
    { id: 'scalp', label: 'Scalp' },
    { id: 'face', label: 'Face' },
    { id: 'hands', label: 'Hands' },
    { id: 'feet', label: 'Feet' },
    { id: 'nails', label: 'Nails' },
    { id: 'oral', label: 'Mouth' },
    { id: 'genital', label: 'Genital (opened deliberately)' },
  ],
  regions: REGIONS,
  findings: ['LESION', 'RASH', 'ITCH', 'PAIN', 'HAIR_LOSS', 'PIGMENT_CHANGE', 'NAIL_CHANGE', 'OTHER'],
  kinds: ['pin', 'area'],
  maxAnnotations: 60,
};

/** Views not shown until the clinician deliberately opens them. */
export const HIDDEN_BY_DEFAULT: readonly string[] = ['genital'];
/** Regions whose photographs need explicit media consent. */
export const MEDIA_CONSENT_REGIONS: readonly string[] = ['genital'];

/** The PASI / EASI body area of a map region (null for mucosa). */
export const bodyAreaOf = (region: string): BodyArea | null => REGIONS.find((x) => x.id === region)?.area ?? null;
