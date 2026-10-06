import { BODY_CHART } from './body.ts';
import { DERM_MAP } from './derm.ts';
import type { DiagramConfig } from './engine.ts';

export * from './engine.ts';
export { BODY_CHART } from './body.ts';
export * from './derm.ts';

/** Every diagram configuration, by id. */
export const DIAGRAMS: Readonly<Record<string, DiagramConfig>> = {
  [BODY_CHART.id]: BODY_CHART,
  [DERM_MAP.id]: DERM_MAP,
};

export const diagramById = (id: string): DiagramConfig | null => DIAGRAMS[id] ?? null;
