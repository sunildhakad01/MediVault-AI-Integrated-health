import { describe, expect, test, vi } from 'vitest';
import { fireEvent, renderHook } from '@testing-library/react';
import { useEscape } from '../hooks/useEscape';

describe('useEscape', () => {
  test('Escape calls the handler while active, and nothing else does', () => {
    const onEscape = vi.fn();
    renderHook(() => useEscape(true, onEscape));
    fireEvent.keyDown(document, { key: 'Enter' });
    expect(onEscape).not.toHaveBeenCalled();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onEscape).toHaveBeenCalledTimes(1);
  });

  test('inactive, or after unmount, Escape does nothing', () => {
    const onEscape = vi.fn();
    const { rerender, unmount } = renderHook(({ active }) => useEscape(active, onEscape), {
      initialProps: { active: false },
    });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onEscape).not.toHaveBeenCalled();
    rerender({ active: true });
    unmount();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onEscape).not.toHaveBeenCalled();
  });

  test('the latest handler runs without re-subscribing', () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = renderHook(({ fn }) => useEscape(true, fn), { initialProps: { fn: first } });
    rerender({ fn: second });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });
});
