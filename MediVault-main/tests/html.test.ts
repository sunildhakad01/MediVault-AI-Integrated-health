import { describe, expect, it } from 'vitest';
import { escapeHtml } from '../utils/html';

describe('escapeHtml (N-38)', () => {
  it('neutralises markup in print-window content', () => {
    const payload = `<img src=x onerror="fetch('/api/v1/x')">'&`;
    const out = escapeHtml(payload);
    expect(out).not.toMatch(/[<>"']/);
    expect(out).toBe('&lt;img src=x onerror=&quot;fetch(&#39;/api/v1/x&#39;)&quot;&gt;&#39;&amp;');
  });

  it('renders null and undefined as empty text', () => {
    expect(escapeHtml(null)).toBe('');
    expect(escapeHtml(undefined)).toBe('');
  });
});
