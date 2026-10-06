import * as React from 'react';
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PHYSIO_ENCOUNTER } from '@medivault/clinical-core/forms';
import { valueProblem, type FieldDefinition, type Row } from '@medivault/clinical-core/fields';
import type { Annotation } from '@medivault/clinical-core/diagrams';
import { RowsEditor } from '../components/clinical/RowsEditor';
import { DiagramEditor } from '../components/diagrams/DiagramEditor';
import { BODY_CHART_ART } from '../components/diagrams/artwork';

// Phase 10b controls: the structured-rows table (ROM) and the diagram engine (body chart).

const rom = PHYSIO_ENCOUNTER.fields.find((f) => f.id === 'physio.rom') as FieldDefinition;
const spec = rom.value as Extract<FieldDefinition['value'], { type: 'rows' }>;

function Rows() {
  const [v, setV] = React.useState<Row[] | null>(null);
  return (
    <>
      <RowsEditor
        idPrefix="rom"
        label="Range of motion"
        columns={spec.columns}
        maxRows={spec.maxRows}
        value={v}
        onChange={setV}
      />
      <output data-testid="value">{JSON.stringify(v)}</output>
    </>
  );
}

function Chart({ initial = null }: { initial?: Annotation[] | null }) {
  const [v, setV] = React.useState<Annotation[] | null>(initial);
  return (
    <>
      <DiagramEditor diagram="physio.bodychart" label="Body chart" value={v} onChange={setV} />
      <output data-testid="chart">{JSON.stringify(v)}</output>
    </>
  );
}

const value = (id: string) => JSON.parse(screen.getByTestId(id).textContent || 'null');

describe('rows editor', () => {
  it('offers only the movements of the chosen joint and no side for the spine; the value validates', async () => {
    render(<Rows />);
    await userEvent.click(screen.getByRole('button', { name: 'Add range of motion row' }));
    await userEvent.selectOptions(screen.getByLabelText(/^Joint/), 'knee');
    const movements = [...(screen.getByLabelText(/^Movement/) as HTMLSelectElement).options].map((o) => o.value);
    expect(movements).toEqual(['', 'flexion', 'extension']);
    await userEvent.selectOptions(screen.getByLabelText(/^Movement/), 'flexion');
    await userEvent.selectOptions(screen.getByLabelText(/^Side/), 'LEFT');
    await userEvent.type(screen.getByLabelText(/^Active/), '95');
    expect(value('value')).toEqual([{ joint: 'knee', movement: 'flexion', side: 'LEFT', active: 95 }]);
    expect(valueProblem(spec, value('value'))).toBeNull();
    // The cervical spine also flexes (the movement stays) but has no side (cleared, not offered).
    await userEvent.selectOptions(screen.getByLabelText(/^Joint/), 'cervical');
    expect(screen.queryByLabelText(/^Side/)).toBeNull();
    expect(value('value')).toEqual([{ joint: 'cervical', movement: 'flexion', active: 95 }]);
    // The elbow has no abduction: a movement not of the new joint is cleared.
    await userEvent.selectOptions(screen.getByLabelText(/^Joint/), 'shoulder');
    await userEvent.selectOptions(screen.getByLabelText(/^Movement/), 'abduction');
    await userEvent.selectOptions(screen.getByLabelText(/^Joint/), 'elbow');
    expect(value('value')).toEqual([{ joint: 'elbow', active: 95 }]);
    await userEvent.click(screen.getByRole('button', { name: 'Remove row 1' }));
    expect(value('value')).toBeNull();
  });
});

describe('diagram engine', () => {
  it('artwork binds every paired region to both sides in both views', () => {
    for (const view of ['anterior', 'posterior']) {
      const knees = BODY_CHART_ART.views[view]?.filter((h) => h.region === 'knee').map((h) => h.side);
      expect(knees?.sort()).toEqual(['LEFT', 'RIGHT']);
    }
    // Front view: the patient's right is on the viewer's left; back view: their left is.
    const front = BODY_CHART_ART.views.anterior?.find((h) => h.region === 'knee' && h.side === 'RIGHT');
    const back = BODY_CHART_ART.views.posterior?.find((h) => h.region === 'knee' && h.side === 'LEFT');
    expect(front?.shape).toEqual(back?.shape);
  });

  it('adds a finding from the keyboard path with its side, and lists it in words', async () => {
    render(<Chart />);
    expect(await screen.findByText('No findings marked.')).toBeTruthy();
    await userEvent.selectOptions(
      screen.getByLabelText('Add a finding at'),
      screen.getByRole('option', { name: 'Knee (left)' }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Add pain area' }));
    const [a] = value('chart') as Annotation[];
    expect(a).toMatchObject({ kind: 'area', view: 'anterior', region: 'knee', side: 'LEFT', finding: 'PAIN' });
    expect(screen.getByText(/1\. Knee \(left\) · Front · Area/)).toBeTruthy();
    await userEvent.type(screen.getByLabelText('Intensity 0–10, finding 1'), '6');
    expect((value('chart') as Annotation[])[0]?.intensity).toBe(6);
    expect(screen.getByRole('img', { name: 'Body chart, Front view: 1 finding' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Remove finding 1' }));
    expect(value('chart')).toBeNull();
  });

  it('a back-view site carries the back view and an unpaired region has no side', async () => {
    render(<Chart />);
    await userEvent.click(await screen.findByRole('button', { name: 'Back' }));
    await userEvent.selectOptions(
      screen.getByLabelText('Add a finding at'),
      screen.getByRole('option', { name: 'Lower back / lumbar spine' }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Add pain area' }));
    const [a] = value('chart') as Annotation[];
    expect(a).toMatchObject({ view: 'posterior', region: 'lumbar' });
    expect(a).not.toHaveProperty('side');
  });
});
