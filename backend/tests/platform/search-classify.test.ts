import { describe, expect, test } from 'vitest';
import { classify, normalisePhone } from '../../src/modules/search/classify.ts';

describe('search query classification (§7.0.11)', () => {
  test('phones normalise to E.164 (+91)', () => {
    expect(normalisePhone('98000 00000')).toBe('+919800000000');
    expect(normalisePhone('+91 98000-00000')).toBe('+919800000000');
    expect(normalisePhone('919800000000')).toBe('+919800000000');
    expect(normalisePhone('09800000000')).toBe('+919800000000');
    expect(normalisePhone('5800000000')).toBeNull();
    expect(normalisePhone('98000')).toBeNull();
    expect(normalisePhone('Asha')).toBeNull();
  });

  test('each kind is recognised; anything else is a name', () => {
    expect(classify(' mv-0123456789 ')).toEqual({ kind: 'mrn', value: 'MV-0123456789' });
    expect(classify('2026-11-02')).toEqual({ kind: 'appointment_date', value: '2026-11-02' });
    expect(classify('91-1234-5678-9012')).toEqual({ kind: 'abha', value: '91123456789012' });
    expect(classify('asha.k@abdm')).toEqual({ kind: 'abha', value: 'asha.k@abdm' });
    expect(classify('98000 00000')).toEqual({ kind: 'phone', value: '+919800000000' });
    expect(classify('j06.9')).toEqual({ kind: 'diagnosis', value: 'J06.9' });
    expect(classify('Asha')).toEqual({ kind: 'name', value: 'Asha' });
    expect(classify('MV-123')).toEqual({ kind: 'name', value: 'MV-123' });
  });
});
