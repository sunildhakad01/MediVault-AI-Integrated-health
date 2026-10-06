import { describe, expect, it } from 'vitest';
import type { CalcResult } from '../src/calc/core.ts';
import {
  bopPct,
  clinicalAttachmentLoss,
  dmft,
  LA_LIMITS,
  laCheck,
  perioGradeSuggestion,
  perioStageSuggestion,
  plaquePct,
} from '../src/calc/dentistry.ts';
import { auditScore, dass21, epds, gad7, k10, pcl5, phq9, rci } from '../src/calc/psychology.ts';
import { bergFallRisk, gaitSpeed, limbSymmetryIndex, tugFallRisk } from '../src/calc/physiotherapy.ts';

// Golden values: brief §8.2 (Dentistry, Psychology, Physiotherapy) and §8.4 (LA limits).

const value = <T>(r: CalcResult<T>): T => {
  if (!r.ok) throw new Error(`expected a value, got: ${r.reason}`);
  return r.value;
};
const reason = (r: CalcResult<unknown>): string => {
  if (r.ok) throw new Error('expected no value');
  return r.reason;
};
const fill = (n: number, v: number) => Array.from({ length: n }, () => v);

describe('dentistry', () => {
  it('DMFT / dmft', () => {
    expect(value(dmft({ decayed: 3, missingDueToCaries: 1, filled: 4 }))).toBe(8);
    expect(value(dmft({ decayed: 2, missingDueToCaries: 0, filled: 1 }, 'primary'))).toBe(3);
    expect(value(dmft({ decayed: 32, missingDueToCaries: 0, filled: 0 }))).toBe(32);
    expect(reason(dmft({ decayed: 12, missingDueToCaries: 5, filled: 5 }, 'primary'))).toMatch(/more than 20/);
    expect(reason(dmft({ decayed: 1.5, missingDueToCaries: 0, filled: 0 }))).toMatch(/whole numbers/);
    expect(reason(dmft(undefined as never))).toMatch(/decayed/);
  });
  it('CAL = PD + recession (negative recession allowed)', () => {
    expect(value(clinicalAttachmentLoss(5, 2))).toBe(7);
    expect(value(clinicalAttachmentLoss(4, -1))).toBe(3);
    expect(value(clinicalAttachmentLoss(0, 0))).toBe(0);
    expect(reason(clinicalAttachmentLoss(25, 0))).toMatch(/probing/);
  });
  it('BOP % and plaque %', () => {
    expect(value(bopPct(12, 168))).toBeCloseTo(7.142857, 5);
    expect(value(plaquePct(28, 112))).toBe(25);
    expect(reason(bopPct(10, 5))).toMatch(/more sites positive/);
    expect(reason(plaquePct(1, 0))).toMatch(/surfaces examined/);
  });
  it('periodontal grade suggestion with smoking and diabetes modifiers', () => {
    const base = { ageYears: 40, cigarettesPerDay: 0, diabeticHbA1cPercent: null };
    expect(value(perioGradeSuggestion({ ...base, boneLossPercent: 8 }))).toBe('A'); // 0.2
    expect(value(perioGradeSuggestion({ ...base, boneLossPercent: 10 }))).toBe('B'); // 0.25
    expect(value(perioGradeSuggestion({ ...base, boneLossPercent: 40 }))).toBe('B'); // 1.0
    expect(value(perioGradeSuggestion({ ...base, boneLossPercent: 41 }))).toBe('C'); // > 1.0
    expect(value(perioGradeSuggestion({ ...base, boneLossPercent: 8, cigarettesPerDay: 5 }))).toBe('B');
    expect(value(perioGradeSuggestion({ ...base, boneLossPercent: 8, cigarettesPerDay: 10 }))).toBe('C');
    expect(value(perioGradeSuggestion({ ...base, boneLossPercent: 41, cigarettesPerDay: 5 }))).toBe('C'); // never lowered
    expect(value(perioGradeSuggestion({ ...base, boneLossPercent: 8, diabeticHbA1cPercent: 6.5 }))).toBe('B');
    expect(value(perioGradeSuggestion({ ...base, boneLossPercent: 8, diabeticHbA1cPercent: 7.0 }))).toBe('C');
    expect(reason(perioGradeSuggestion({ ...base, boneLossPercent: 8, diabeticHbA1cPercent: 40 }))).toMatch(/HbA1c/);
    expect(reason(perioGradeSuggestion({ ...base, boneLossPercent: 8, ageYears: 0 }))).toMatch(/age/);
  });
  it('periodontal stage suggestion = the highest criterion', () => {
    const s = (cal: number, rbl: number, lost: number) =>
      perioStageSuggestion({ worstInterdentalCalMm: cal, boneLossPercent: rbl, teethLostToPeriodontitis: lost });
    expect(value(s(2, 10, 0))).toBe('I');
    expect(value(s(3, 10, 0))).toBe('II');
    expect(value(s(4, 33, 0))).toBe('II');
    expect(value(s(5, 10, 0))).toBe('III');
    expect(value(s(1, 34, 0))).toBe('III');
    expect(value(s(1, 15, 0))).toBe('II');
    expect(value(s(2, 10, 5))).toBe('IV');
    expect(reason(s(0, 10, 0))).toMatch(/does not apply/);
    expect(reason(s(2, 120, 0))).toMatch(/bone loss/);
  });

  describe('local anaesthetic hard stop (§8.4)', () => {
    it('ships exactly the six agents of the table, marked pending clinical review', () => {
      expect(LA_LIMITS.agents.map((a) => [a.id, a.mgPerKg, a.absoluteMaxMg])).toEqual([
        ['lidocaine_2_plain', 4.4, 300],
        ['lidocaine_2_adrenaline', 7.0, 500],
        ['articaine_4_adrenaline', 7.0, 500],
        ['mepivacaine_3_plain', 6.6, 400],
        ['mepivacaine_2_vasoconstrictor', 6.6, 400],
        ['prilocaine_4', 8.0, 600],
        ['bupivacaine_0_5_adrenaline', 1.3, 90],
      ]);
      expect(LA_LIMITS.reviewedBy).toBeNull();
    });
    it('adult with adrenaline: well within the limit', () => {
      const r = value(
        laCheck({ agentId: 'lidocaine_2_adrenaline', cartridgeVolumesMl: [2.2, 2.2, 2.2], weightKg: 70 }),
      );
      expect(r.totalMg).toBeCloseTo(132, 9);
      expect(r.maxMg).toBe(490);
      expect(r.status).toBe('ok');
      expect(r.pendingClinicalReview).toBe(true);
    });
    it('adult plain lidocaine: absolute maximum caps the per-kg limit', () => {
      const r = value(
        laCheck({
          agentId: 'lidocaine_2_plain',
          cartridgeVolumesMl: [2.2, 2.2, 2.2, 2.2, 2.2, 2.2, 2.2, 2.2],
          weightKg: 90,
        }),
      );
      expect(r.maxMg).toBe(300); // 4.4 × 90 = 396 > 300
      expect(r.totalMg).toBeCloseTo(352, 9);
      expect(r.status).toBe('hard_stop');
    });
    it('child: always weight-based; warning from 80 %, hard stop above 100 %', () => {
      const warn = value(
        laCheck({ agentId: 'bupivacaine_0_5_adrenaline', cartridgeVolumesMl: [1.8, 1.8], weightKg: 20 }),
      );
      expect(warn.maxMg).toBe(26);
      expect(warn.percentOfMax).toBeCloseTo(69.23, 2);
      expect(warn.status).toBe('ok');
      const at80 = value(laCheck({ agentId: 'articaine_4_adrenaline', cartridgeVolumesMl: [1.7, 1.1], weightKg: 20 }));
      expect(at80.percentOfMax).toBeCloseTo(80, 9);
      expect(at80.status).toBe('warning');
      const at100 = value(
        laCheck({ agentId: 'articaine_4_adrenaline', cartridgeVolumesMl: [1.75, 1.75], weightKg: 20 }),
      );
      expect(at100.percentOfMax).toBeCloseTo(100, 9);
      expect(at100.status).toBe('warning');
      const over = value(laCheck({ agentId: 'articaine_4_adrenaline', cartridgeVolumesMl: [1.8, 1.8], weightKg: 20 }));
      expect(over.status).toBe('hard_stop');
    });
    it('never assumes a volume, a weight or an agent', () => {
      expect(reason(laCheck({ agentId: 'cocaine' as never, cartridgeVolumesMl: [1.8], weightKg: 70 }))).toMatch(
        /unknown/,
      );
      expect(reason(laCheck({ agentId: 'prilocaine_4', cartridgeVolumesMl: [1.8], weightKg: Number.NaN }))).toMatch(
        /weight is missing/,
      );
      expect(reason(laCheck({ agentId: 'prilocaine_4', cartridgeVolumesMl: [], weightKg: 70 }))).toMatch(
        /cartridge volume/,
      );
      expect(reason(laCheck({ agentId: 'prilocaine_4', cartridgeVolumesMl: 'x' as never, weightKg: 70 }))).toMatch(
        /cartridge volume/,
      );
      expect(reason(laCheck({ agentId: 'prilocaine_4', cartridgeVolumesMl: [0], weightKg: 70 }))).toMatch(
        /cartridge 1 volume/,
      );
    });
  });
});

describe('psychology', () => {
  it('PHQ-9 bands and the item-9 escalation', () => {
    expect(value(phq9([0, 0, 0, 0, 0, 0, 0, 0, 0]))).toEqual({ score: 0, severity: 'minimal', riskEscalation: false });
    expect(value(phq9([1, 1, 1, 1, 1, 0, 0, 0, 0])).severity).toBe('mild');
    expect(value(phq9([2, 2, 2, 2, 2, 0, 0, 0, 0])).severity).toBe('moderate');
    expect(value(phq9([3, 3, 3, 3, 3, 0, 0, 0, 0])).severity).toBe('moderately_severe');
    expect(value(phq9([3, 3, 3, 3, 3, 3, 2, 0, 0])).severity).toBe('severe');
    expect(value(phq9([0, 0, 0, 0, 0, 0, 0, 0, 1]))).toEqual({ score: 1, severity: 'minimal', riskEscalation: true });
    expect(reason(phq9([0, 0, 0]))).toMatch(/exactly 9/);
  });
  it('GAD-7 bands', () => {
    expect(value(gad7(fill(7, 0))).severity).toBe('minimal');
    expect(value(gad7([2, 2, 1, 0, 0, 0, 0])).severity).toBe('mild');
    expect(value(gad7([2, 2, 2, 2, 2, 0, 0])).severity).toBe('moderate');
    expect(value(gad7(fill(7, 3)))).toEqual({ score: 21, severity: 'severe' });
    expect(reason(gad7(fill(7, 4)))).toMatch(/item 1/);
  });
  it('DASS-21: subscale × 2 and bands', () => {
    expect(value(dass21({ depression: 4, anxiety: 3, stress: 7 }))).toEqual({
      depression: { score: 8, band: 'normal' },
      anxiety: { score: 6, band: 'normal' },
      stress: { score: 14, band: 'normal' },
    });
    expect(value(dass21({ depression: 6, anxiety: 4, stress: 8 }))).toEqual({
      depression: { score: 12, band: 'mild' },
      anxiety: { score: 8, band: 'mild' },
      stress: { score: 16, band: 'mild' },
    });
    expect(value(dass21({ depression: 10, anxiety: 7, stress: 12 })).depression.band).toBe('moderate');
    expect(value(dass21({ depression: 13, anxiety: 9, stress: 16 })).anxiety.band).toBe('severe');
    expect(value(dass21({ depression: 14, anxiety: 10, stress: 17 })).stress.band).toBe('extremely_severe');
    expect(reason(dass21({ depression: 22, anxiety: 0, stress: 0 }))).toMatch(/depression/);
    expect(reason(dass21(undefined as never))).toMatch(/depression/);
  });
  it('K10 levels, PCL-5 cut-off, AUDIT zones, EPDS', () => {
    expect(value(k10(fill(10, 1)))).toEqual({ score: 10, level: 'low' });
    expect(value(k10([2, 2, 2, 2, 2, 2, 1, 1, 1, 1])).level).toBe('moderate');
    expect(value(k10(fill(10, 2))).level).toBe('moderate');
    expect(value(k10([3, 3, 3, 3, 3, 3, 3, 3, 3, 2])).level).toBe('high');
    expect(value(k10(fill(10, 3))).level).toBe('very_high');
    expect(reason(k10(fill(10, 0)))).toMatch(/item 1/);
    expect(value(pcl5([...fill(16, 2), 1, 0, 0, 0])).provisionalPositive).toBe(true); // 33
    expect(value(pcl5([...fill(16, 2), 0, 0, 0, 0])).provisionalPositive).toBe(false); // 32
    expect(reason(pcl5(fill(19, 0)))).toMatch(/exactly 20/);
    expect(value(auditScore([1, 1, 1, 1, 1, 1, 1, 0, 0, 0])).zone).toBe('low_risk');
    expect(value(auditScore([1, 1, 1, 1, 1, 1, 1, 1, 0, 0])).zone).toBe('hazardous');
    expect(value(auditScore([2, 2, 2, 2, 2, 2, 2, 2, 0, 0])).zone).toBe('harmful');
    expect(value(auditScore([2, 2, 2, 2, 2, 2, 2, 2, 2, 2])).zone).toBe('possible_dependence');
    expect(reason(auditScore([0, 0, 0, 0, 0, 0, 0, 0, 1, 0]))).toMatch(/item 9/);
    expect(reason(auditScore(fill(9, 0)))).toMatch(/exactly 10/);
    expect(value(epds([...fill(9, 0), 1]))).toEqual({ score: 1, probableDepression: false, riskEscalation: true });
    expect(value(epds([2, 2, 2, 2, 2, 1, 1, 1, 0, 0]))).toEqual({
      score: 13,
      probableDepression: true,
      riskEscalation: false,
    });
    expect(reason(epds(fill(10, 4)))).toMatch(/item 1/);
  });
  it('reliable change index', () => {
    const r = value(rci({ before: 20, after: 10, sd: 10, reliability: 0.8 }));
    expect(r.rci).toBeCloseTo(-1.5811, 4);
    expect(r.reliable).toBe(false);
    expect(value(rci({ before: 25, after: 10, sd: 5, reliability: 0.9 })).reliable).toBe(true);
    expect(reason(rci({ before: 1, after: 2, sd: 0, reliability: 0.8 }))).toMatch(/SD/);
  });
});

describe('physiotherapy', () => {
  it('gait speed, limb symmetry, fall-risk flags', () => {
    expect(value(gaitSpeed(6, 5))).toBe(1.2);
    expect(reason(gaitSpeed(6, 0))).toMatch(/time/);
    expect(value(limbSymmetryIndex(85, 100))).toBe(85);
    expect(reason(limbSymmetryIndex(85, 0))).toMatch(/uninvolved/);
    expect(value(tugFallRisk(13.5))).toBe(true);
    expect(value(tugFallRisk(13.4))).toBe(false);
    expect(reason(tugFallRisk(0))).toMatch(/TUG/);
    expect(value(bergFallRisk(44))).toBe(true);
    expect(value(bergFallRisk(45))).toBe(false);
    expect(reason(bergFallRisk(57))).toMatch(/Berg/);
  });
});
