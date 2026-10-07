// Tooth notation (brief §7.3). The canonical id is FDI two-digit (11–48 permanent, 51–85
// primary); FDI, Universal (1–32, A–T) and Palmer are rendered/parsed here only.

export type Quadrant = 'UR' | 'UL' | 'LL' | 'LR';
export type Dentition = 'permanent' | 'primary';

const QUADRANTS: Quadrant[] = ['UR', 'UL', 'LL', 'LR'];

/** All 52 canonical FDI ids: 32 permanent then 20 primary. */
export const FDI_TEETH: readonly number[] = [
  ...[1, 2, 3, 4].flatMap((q) => [1, 2, 3, 4, 5, 6, 7, 8].map((p) => q * 10 + p)),
  ...[5, 6, 7, 8].flatMap((q) => [1, 2, 3, 4, 5].map((p) => q * 10 + p)),
];
const FDI_SET = new Set(FDI_TEETH);

export const isFdi = (id: number): boolean => FDI_SET.has(id);

export function describe(fdi: number): { quadrant: Quadrant; position: number; dentition: Dentition } | null {
  if (!isFdi(fdi)) return null;
  const q = Math.floor(fdi / 10);
  const primary = q >= 5;
  return {
    quadrant: QUADRANTS[(primary ? q - 5 : q - 1) as 0 | 1 | 2 | 3] as Quadrant,
    position: fdi % 10,
    dentition: primary ? 'primary' : 'permanent',
  };
}

// Universal: permanent 1 (upper right third molar, 18) → 16 (upper left third molar, 28),
// 17 (lower left third molar, 38) → 32 (lower right third molar, 48); primary A (55) → J (65),
// K (75) → T (85).
const UNIVERSAL_PERMANENT: number[] = [
  18, 17, 16, 15, 14, 13, 12, 11, 21, 22, 23, 24, 25, 26, 27, 28, 38, 37, 36, 35, 34, 33, 32, 31, 41, 42, 43, 44, 45,
  46, 47, 48,
];
const UNIVERSAL_PRIMARY: number[] = [55, 54, 53, 52, 51, 61, 62, 63, 64, 65, 75, 74, 73, 72, 71, 81, 82, 83, 84, 85];
const LETTERS = 'ABCDEFGHIJKLMNOPQRST';

export function toUniversal(fdi: number): string | null {
  const p = UNIVERSAL_PERMANENT.indexOf(fdi);
  if (p !== -1) return String(p + 1);
  const c = UNIVERSAL_PRIMARY.indexOf(fdi);
  return c !== -1 ? (LETTERS[c] as string) : null;
}

export function fromUniversal(code: string): number | null {
  const s = String(code).trim().toUpperCase();
  if (/^\d{1,2}$/.test(s)) return UNIVERSAL_PERMANENT[Number(s) - 1] ?? null;
  if (/^[A-T]$/.test(s)) return UNIVERSAL_PRIMARY[LETTERS.indexOf(s)] ?? null;
  return null;
}

// Palmer: quadrant glyph + position (1–8 permanent, A–E primary); the bracket opens toward the
// midline as on a Zsigmondy grid: UR 6┘, UL └6, LR 6┐, LL ┌6.
const PRIMARY_POS = 'ABCDE';

export function toPalmer(fdi: number): string | null {
  const d = describe(fdi);
  if (!d) return null;
  const mark = d.dentition === 'primary' ? (PRIMARY_POS[d.position - 1] as string) : String(d.position);
  switch (d.quadrant) {
    case 'UR':
      return `${mark}┘`;
    case 'UL':
      return `└${mark}`;
    case 'LR':
      return `${mark}┐`;
    default:
      return `┌${mark}`;
  }
}

export function fromPalmer(code: string): number | null {
  const m = /^(?:([1-8A-E])([┘┐])|([└┌])([1-8A-E]))$/.exec(String(code).trim().toUpperCase());
  if (!m) return null;
  const mark = (m[1] ?? m[4]) as string;
  const glyph = (m[2] ?? m[3]) as string;
  const quadrant: Quadrant = glyph === '┘' ? 'UR' : glyph === '└' ? 'UL' : glyph === '┐' ? 'LR' : 'LL';
  const primary = /[A-E]/.test(mark);
  const position = primary ? PRIMARY_POS.indexOf(mark) + 1 : Number(mark);
  const q = QUADRANTS.indexOf(quadrant) + (primary ? 5 : 1);
  return q * 10 + position;
}

export type Notation = 'FDI' | 'Universal' | 'Palmer';

export function render(fdi: number, notation: Notation): string | null {
  if (notation === 'FDI') return isFdi(fdi) ? String(fdi) : null;
  return notation === 'Universal' ? toUniversal(fdi) : toPalmer(fdi);
}

export function parse(code: string, notation: Notation): number | null {
  if (notation === 'FDI') {
    const n = Number(String(code).trim());
    return isFdi(n) ? n : null;
  }
  return notation === 'Universal' ? fromUniversal(code) : fromPalmer(code);
}

const QUADRANT_WORDS: Record<Quadrant, string> = {
  UR: 'upper right',
  UL: 'upper left',
  LL: 'lower left',
  LR: 'lower right',
};
const PERMANENT_NAMES = [
  'central incisor',
  'lateral incisor',
  'canine',
  'first premolar',
  'second premolar',
  'first molar',
  'second molar',
  'third molar',
];
const PRIMARY_NAMES = ['central incisor', 'lateral incisor', 'canine', 'first molar', 'second molar'];

/** The tooth in words, e.g. 16 → "upper right first molar", 75 → "lower left primary second molar". */
export function toothName(fdi: number): string | null {
  const d = describe(fdi);
  if (!d) return null;
  const names = d.dentition === 'primary' ? PRIMARY_NAMES : PERMANENT_NAMES;
  return `${QUADRANT_WORDS[d.quadrant]} ${d.dentition === 'primary' ? 'primary ' : ''}${names[d.position - 1]}`;
}
