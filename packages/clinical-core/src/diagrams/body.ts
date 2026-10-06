import type { DiagramConfig, DiagramRegion } from './engine.ts';

// Physiotherapy body chart (brief §7.0.7, §7.5): pain and symptom areas on anterior and
// posterior views. Region names are plain anatomical regions; SNOMED bindings are null until
// the terminology importer fills them. A dermatome overlay needs artwork drawn from a
// clinically reviewed source and is not part of this version (dermatomes are recorded in the
// neurological screen instead).

const BOTH = ['anterior', 'posterior'] as const;
const r = (id: string, label: string, views: readonly string[], paired: boolean): DiagramRegion => ({
  id,
  label,
  views,
  paired,
  snomed: null,
});

export const BODY_CHART: DiagramConfig = {
  id: 'physio.bodychart',
  version: 1,
  label: 'Body chart',
  views: [
    { id: 'anterior', label: 'Front' },
    { id: 'posterior', label: 'Back' },
  ],
  regions: [
    r('head', 'Head', BOTH, false),
    r('neck', 'Neck / cervical spine', BOTH, false),
    r('shoulder', 'Shoulder', BOTH, true),
    r('upper_arm', 'Upper arm', BOTH, true),
    r('elbow', 'Elbow', BOTH, true),
    r('forearm', 'Forearm', BOTH, true),
    r('wrist_hand', 'Wrist and hand', BOTH, true),
    r('chest', 'Chest', ['anterior'], false),
    r('abdomen', 'Abdomen', ['anterior'], false),
    r('thoracic', 'Upper and mid back / thoracic spine', ['posterior'], false),
    r('lumbar', 'Lower back / lumbar spine', ['posterior'], false),
    r('sacral', 'Sacrum and sacroiliac region', ['posterior'], false),
    r('buttock', 'Buttock', ['posterior'], true),
    r('hip_groin', 'Hip and groin', ['anterior'], true),
    r('thigh', 'Thigh', BOTH, true),
    r('knee', 'Knee', BOTH, true),
    r('lower_leg', 'Lower leg', BOTH, true),
    r('ankle_foot', 'Ankle and foot', BOTH, true),
  ],
  findings: ['PAIN', 'ACHE', 'STIFFNESS', 'PARAESTHESIA', 'NUMBNESS', 'WEAKNESS', 'SWELLING', 'OTHER'],
  kinds: ['pin', 'area', 'arrow'],
  maxAnnotations: 40,
};
