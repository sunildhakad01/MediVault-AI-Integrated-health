// Original base artwork for diagram configurations (brief §7.0.7: draw simple vector shapes,
// never copy textbook or vendor diagrams). Each shape is a named hit region bound to a region
// id of the clinical-core configuration, with the side it represents for paired structures.
// Coordinates are in a 200 × 380 view box.

export type Shape =
  | { type: 'ellipse'; cx: number; cy: number; rx: number; ry: number }
  | { type: 'rect'; x: number; y: number; w: number; h: number; r?: number };

export interface HitRegion {
  region: string;
  side?: 'LEFT' | 'RIGHT';
  shape: Shape;
}

export interface Artwork {
  viewBox: { w: number; h: number };
  views: Record<string, readonly HitRegion[]>;
}

const e = (cx: number, cy: number, rx: number, ry: number): Shape => ({ type: 'ellipse', cx, cy, rx, ry });
const r = (x: number, y: number, w: number, h: number, rr = 6): Shape => ({ type: 'rect', x, y, w, h, r: rr });

/** Paired regions as drawn: `near` is the side on the viewer's left. */
function limbs(near: 'LEFT' | 'RIGHT'): HitRegion[] {
  const far = near === 'LEFT' ? 'RIGHT' : 'LEFT';
  const pair = (region: string, a: Shape, b: Shape): HitRegion[] => [
    { region, side: near, shape: a },
    { region, side: far, shape: b },
  ];
  return [
    ...pair('shoulder', e(66, 74, 13, 10), e(134, 74, 13, 10)),
    ...pair('upper_arm', r(50, 84, 15, 46), r(135, 84, 15, 46)),
    ...pair('elbow', e(56, 136, 9, 8), e(144, 136, 9, 8)),
    ...pair('forearm', r(45, 144, 15, 44), r(140, 144, 15, 44)),
    ...pair('wrist_hand', e(51, 202, 10, 14), e(149, 202, 10, 14)),
    ...pair('thigh', r(79, 180, 20, 66, 8), r(101, 180, 20, 66, 8)),
    ...pair('knee', e(89, 254, 11, 9), e(111, 254, 11, 9)),
    ...pair('lower_leg', r(80, 264, 18, 70, 7), r(102, 264, 18, 70, 7)),
    ...pair('ankle_foot', e(88, 346, 12, 9), e(112, 346, 12, 9)),
  ];
}

/** Front (patient faces the viewer: their right is on the viewer's left) and back views. */
export const BODY_CHART_ART: Artwork = {
  viewBox: { w: 200, h: 380 },
  views: {
    anterior: [
      { region: 'head', shape: e(100, 32, 19, 23) },
      { region: 'neck', shape: r(91, 55, 18, 11, 4) },
      { region: 'chest', shape: r(78, 66, 44, 48, 8) },
      { region: 'abdomen', shape: r(80, 114, 40, 42, 8) },
      { region: 'hip_groin', side: 'RIGHT', shape: r(79, 156, 20, 24, 6) },
      { region: 'hip_groin', side: 'LEFT', shape: r(101, 156, 20, 24, 6) },
      ...limbs('RIGHT'),
    ],
    posterior: [
      { region: 'head', shape: e(100, 32, 19, 23) },
      { region: 'neck', shape: r(91, 55, 18, 11, 4) },
      { region: 'thoracic', shape: r(78, 66, 44, 50, 8) },
      { region: 'lumbar', shape: r(80, 116, 40, 28, 6) },
      { region: 'sacral', shape: r(88, 144, 24, 12, 4) },
      { region: 'buttock', side: 'LEFT', shape: r(79, 156, 20, 24, 8) },
      { region: 'buttock', side: 'RIGHT', shape: r(101, 156, 20, 24, 8) },
      ...limbs('LEFT'),
    ],
  },
};

/** Paired shapes: `near` is the side drawn on the viewer's left. */
const both = (region: string, near: 'LEFT' | 'RIGHT', a: Shape, b: Shape): HitRegion[] => [
  { region, side: near, shape: a },
  { region, side: near === 'LEFT' ? 'RIGHT' : 'LEFT', shape: b },
];

/**
 * Dermatology body map (§7.2): front and back with scalp, face, hands, feet, nails, mouth and
 * genital insets (the genital view is opened deliberately). Front views show the patient's
 * right on the viewer's left; back views their left.
 */
export const DERM_MAP_ART: Artwork = {
  viewBox: { w: 200, h: 380 },
  views: {
    anterior: [
      { region: 'scalp', shape: e(100, 14, 16, 8) },
      { region: 'face', shape: e(100, 37, 17, 17) },
      { region: 'neck', shape: r(91, 55, 18, 11, 4) },
      { region: 'chest', shape: r(78, 66, 44, 40, 8) },
      { region: 'abdomen', shape: r(80, 106, 40, 50, 8) },
      ...both('axilla', 'RIGHT', e(71, 86, 5, 8), e(129, 86, 5, 8)),
      ...both('groin', 'RIGHT', r(81, 156, 17, 16, 5), r(102, 156, 17, 16, 5)),
      ...both('upper_arm', 'RIGHT', r(50, 74, 15, 50), r(135, 74, 15, 50)),
      ...both('forearm', 'RIGHT', r(45, 128, 15, 52), r(140, 128, 15, 52)),
      ...both('palm', 'RIGHT', e(51, 196, 10, 13), e(149, 196, 10, 13)),
      ...both('thigh', 'RIGHT', r(79, 174, 20, 72, 8), r(101, 174, 20, 72, 8)),
      ...both('lower_leg', 'RIGHT', r(80, 250, 18, 80, 7), r(102, 250, 18, 80, 7)),
      ...both('foot_dorsum', 'RIGHT', e(88, 344, 12, 9), e(112, 344, 12, 9)),
    ],
    posterior: [
      { region: 'scalp', shape: e(100, 32, 19, 23) },
      { region: 'neck', shape: r(91, 55, 18, 11, 4) },
      { region: 'upper_back', shape: r(78, 66, 44, 48, 8) },
      { region: 'lower_back', shape: r(80, 114, 40, 38, 8) },
      ...both('buttock', 'LEFT', r(79, 152, 20, 24, 8), r(101, 152, 20, 24, 8)),
      ...both('upper_arm', 'LEFT', r(50, 74, 15, 50), r(135, 74, 15, 50)),
      ...both('forearm', 'LEFT', r(45, 128, 15, 52), r(140, 128, 15, 52)),
      ...both('hand_dorsum', 'LEFT', e(51, 196, 10, 13), e(149, 196, 10, 13)),
      ...both('thigh', 'LEFT', r(79, 178, 20, 68, 8), r(101, 178, 20, 68, 8)),
      ...both('lower_leg', 'LEFT', r(80, 250, 18, 80, 7), r(102, 250, 18, 80, 7)),
      ...both('sole', 'LEFT', e(88, 344, 12, 9), e(112, 344, 12, 9)),
    ],
    scalp: [{ region: 'scalp', shape: e(100, 150, 70, 80) }],
    face: [
      { region: 'face', shape: e(100, 170, 60, 80) },
      ...both('ear', 'RIGHT', e(32, 170, 10, 22), e(168, 170, 10, 22)),
      { region: 'lips', shape: r(80, 212, 40, 14, 7) },
    ],
    hands: [
      ...both('palm', 'RIGHT', r(20, 50, 70, 120, 20), r(110, 50, 70, 120, 20)),
      ...both('hand_dorsum', 'RIGHT', r(20, 210, 70, 120, 20), r(110, 210, 70, 120, 20)),
    ],
    feet: [
      ...both('foot_dorsum', 'RIGHT', r(25, 50, 60, 130, 25), r(115, 50, 60, 130, 25)),
      ...both('sole', 'RIGHT', r(25, 210, 60, 130, 25), r(115, 210, 60, 130, 25)),
    ],
    nails: [
      ...both('fingernail', 'RIGHT', r(20, 70, 70, 90, 12), r(110, 70, 70, 90, 12)),
      ...both('toenail', 'RIGHT', r(20, 220, 70, 90, 12), r(110, 220, 70, 90, 12)),
    ],
    oral: [
      { region: 'lips', shape: r(40, 100, 120, 50, 25) },
      { region: 'oral_mucosa', shape: r(50, 170, 100, 120, 20) },
    ],
    genital: [{ region: 'genital', shape: e(100, 190, 50, 60) }],
  },
};

export const ARTWORK: Readonly<Record<string, Artwork>> = {
  'physio.bodychart': BODY_CHART_ART,
  'derm.bodymap': DERM_MAP_ART,
};

/** The centre of a shape (where a finding added from the list is placed). */
export function centre(s: Shape): { x: number; y: number } {
  return s.type === 'ellipse' ? { x: s.cx, y: s.cy } : { x: s.x + s.w / 2, y: s.y + s.h / 2 };
}
