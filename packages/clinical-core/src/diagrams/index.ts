import { BODY_CHART } from './body.ts';
import type { DiagramConfig } from './engine.ts';

export * from './engine.ts';
export { BODY_CHART } from './body.ts';

/** Every diagram configuration, by id. */
export const DIAGRAMS: Readonly<Record<string, DiagramConfig>> = {
  [BODY_CHART.id]: BODY_CHART,
};

export const diagramById = (id: string): DiagramConfig | null => DIAGRAMS[id] ?? null;
