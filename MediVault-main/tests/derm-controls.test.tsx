import * as React from 'react';
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DERM_MAP, type Annotation } from '@medivault/clinical-core/diagrams';
import { DiagramEditor } from '../components/diagrams/DiagramEditor';
import { DERM_MAP_ART } from '../components/diagrams/artwork';

// Phase 10d controls: the dermatology body map artwork is bound to the clinical-core regions
// (laterality on paired regions only), and the genital view opens only deliberately.

describe('dermatology body map artwork', () => {
  it('binds every shape to a region of that view, with a side exactly on paired regions', () => {
    const problems: string[] = [];
    for (const [view, hits] of Object.entries(DERM_MAP_ART.views)) {
      if (!DERM_MAP.views.some((v) => v.id === view)) problems.push(`unknown view ${view}`);
      for (const h of hits) {
        const r = DERM_MAP.regions.find((x) => x.id === h.region);
        if (!r) problems.push(`${view}: unknown region ${h.region}`);
        else {
          if (!r.views.includes(view)) problems.push(`${view}: ${h.region} is not on this view`);
          if (r.paired !== !!h.side) problems.push(`${view}: ${h.region} side ${h.side ?? 'none'}`);
        }
      }
    }
    expect(problems).toEqual([]);
    // Every region can be reached on at least one view; paired ones on both sides.
    for (const r of DERM_MAP.regions) {
      const hits = Object.values(DERM_MAP_ART.views).flatMap((hs) => hs.filter((h) => h.region === r.id));
      expect(hits.length, r.id).toBeGreaterThan(0);
      if (r.paired) expect(new Set(hits.map((h) => h.side)), r.id).toEqual(new Set(['LEFT', 'RIGHT']));
    }
  });
});

function Map({ initial = null }: { initial?: Annotation[] | null }) {
  const [v, setV] = React.useState<Annotation[] | null>(initial);
  return (
    <>
      <DiagramEditor diagram="derm.bodymap" label="Site" value={v} onChange={setV} />
      <output data-testid="value">{JSON.stringify(v)}</output>
    </>
  );
}

describe('genital view', () => {
  it('is hidden until opened deliberately, then a site can be marked on it', async () => {
    const user = userEvent.setup();
    render(<Map />);
    expect(screen.queryByRole('button', { name: /^Genital/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Open the genital view' }));
    expect(screen.getByRole('button', { name: /^Genital/, pressed: true })).toBeTruthy();
    await user.selectOptions(screen.getByLabelText('Add a finding at'), 'Genital region');
    await user.click(screen.getByRole('button', { name: /Add .* area/ }));
    expect(JSON.parse(screen.getByTestId('value').textContent ?? 'null')).toMatchObject([
      { view: 'genital', region: 'genital', kind: 'area' },
    ]);
  });

  it('is shown when a recorded finding is on it', () => {
    render(
      <Map
        initial={[{ id: 'g1', kind: 'area', view: 'genital', region: 'genital', finding: 'RASH', x: 0.5, y: 0.5 }]}
      />,
    );
    expect(screen.getByRole('button', { name: /^Genital/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Open the genital view' })).toBeNull();
  });
});
