import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

// Phase 11.11: an AI draft stays in its own "review before use" panel; text reaches a field only
// when the clinician inserts it, into a field they choose; a refused draft offers no insert.

const post = vi.fn();
vi.mock('../utils/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/api')>()),
  default: { get: vi.fn(), post: (...a: unknown[]) => post(...a), request: vi.fn() },
}));
const { default: AiDraftPanel } = await import('../components/clinical/encounter/AiDraftPanel');
afterEach(() => post.mockReset());

const targets = [
  { id: 'core.complaint', label: 'Presenting complaint' },
  { id: 'core.plan', label: 'Plan' },
];
const answer = (data: Record<string, unknown>) =>
  post.mockResolvedValue({
    data: { success: true, data: { disclaimer: null, contextIncluded: ['DEMOGRAPHICS'], blocked: false, ...data } },
  });

describe('AI draft panel', () => {
  it('shows the draft for review; nothing is inserted until the clinician chooses a field and inserts', async () => {
    answer({
      draft: 'Known hypertensive on amlodipine; fever for three days.',
      response: 'Known hypertensive on amlodipine; fever for three days.\n\nDecision support only.',
      disclaimer: 'Decision support only.',
    });
    const onInsert = vi.fn();
    render(<AiDraftPanel patientId="p1" targets={targets} onInsert={onInsert} />);
    expect(screen.getByRole('heading', { name: 'AI draft — review before use' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Draft with AI-Vaidya' }));
    expect((await screen.findByRole('region', { name: 'AI draft' })).textContent).toContain('amlodipine');
    expect(post).toHaveBeenCalledWith('/v1/ai/query', expect.objectContaining({ patientId: 'p1' }), expect.anything());
    expect(onInsert).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole('combobox', { name: 'Insert into' }), { target: { value: 'core.plan' } });
    fireEvent.click(screen.getByRole('button', { name: 'Insert draft' }));
    expect(onInsert).toHaveBeenCalledWith('core.plan', 'Known hypertensive on amlodipine; fever for three days.');
    expect(screen.getByRole('status').textContent).toContain('marked AI-assisted');
  });

  it('a refused draft is shown but cannot be inserted', async () => {
    answer({ draft: 'AI-Vaidya could not produce an answer that passes its safety checks.', blocked: true });
    render(<AiDraftPanel patientId="p1" targets={targets} onInsert={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Draft with AI-Vaidya' }));
    await screen.findByRole('region', { name: 'AI draft' });
    expect(screen.queryByRole('button', { name: 'Insert draft' })).toBeNull();
  });
});
