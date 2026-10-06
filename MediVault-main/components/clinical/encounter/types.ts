import type { Output } from '../../../lib/api/typed';

// Shapes of the encounter API, taken from the generated contract (packages/contracts).
export type EncounterView = Output<'/v1/encounters/{id}', 'get'>['data'];
export type EncounterContext = Output<'/v1/encounters/{id}/context', 'get'>['data'];
export type RxDraft = Output<'/v1/prescriptions/encounter/{encounterId}', 'get'>['data'][number];
export type RxCheck = Output<'/v1/prescriptions/{id}/check', 'get'>['data'];
export type RxFinding = RxCheck['findings'][number];
export type RxItem = RxDraft['items'][number];
export type VersionSummary = Output<'/v1/encounters/{id}/versions', 'get'>['data'][number];
export type VersionDetail = Output<'/v1/encounters/{id}/versions/{versionNo}', 'get'>['data'];
export type TimelinePage = Output<'/v1/patients/{patientId}/timeline', 'get'>['data'];
