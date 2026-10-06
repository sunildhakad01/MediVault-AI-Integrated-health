import type { Workspace } from '../fields/types.ts';

// Instrument registry seed (brief §7.0.13, §8.3). Every instrument is treated as copyrighted
// until proven otherwise: an instrument renders only when enabled and either FREE or licensed
// with a customer licence reference recorded. Item wording is NOT shipped in code — enabled
// instruments are administered from the official form (responses entered by item number)
// until a human imports the verbatim item text with its attribution. Licensed instruments can
// still be recorded as externally administered results (numbers only, no item content).

export type LicenceStatus = 'FREE' | 'PERMISSION_REQUIRED' | 'LICENSED' | 'RESTRICTED';

export interface InstrumentSeed {
  id: string;
  name: string;
  workspace: Workspace;
  licenceStatus: LicenceStatus;
  enabled: boolean;
  /** Citation from brief §8.2 where it gives one; null otherwise (recorded by the reviewer). */
  citation: string | null;
}

const free = (id: string, name: string, workspace: Workspace, citation: string | null = null): InstrumentSeed => ({
  id,
  name,
  workspace,
  licenceStatus: 'FREE',
  enabled: true,
  citation,
});
const permission = (id: string, name: string, workspace: Workspace): InstrumentSeed => ({
  id,
  name,
  workspace,
  licenceStatus: 'PERMISSION_REQUIRED',
  enabled: false,
  citation: null,
});
const licensed = (id: string, name: string, workspace: Workspace): InstrumentSeed => ({
  id,
  name,
  workspace,
  licenceStatus: 'LICENSED',
  enabled: false,
  citation: null,
});

export const INSTRUMENT_SEED: readonly InstrumentSeed[] = [
  // ── enabled (free, attribution required) ──
  free('phq9', 'PHQ-9', 'PSYCHOLOGY', 'Kroenke 2001'),
  free('phq2', 'PHQ-2', 'PSYCHOLOGY'),
  free('gad7', 'GAD-7', 'PSYCHOLOGY', 'Spitzer 2006'),
  free('gad2', 'GAD-2', 'PSYCHOLOGY'),
  free('audit', 'AUDIT', 'PSYCHOLOGY', 'WHO'),
  free('auditc', 'AUDIT-C', 'PSYCHOLOGY'),
  free('epds', 'EPDS', 'PSYCHOLOGY', 'Cox 1987'),
  free('dass21', 'DASS-21', 'PSYCHOLOGY', 'Lovibond 1995'),
  free('k10', 'K10', 'PSYCHOLOGY', 'Andrews & Slade 2001'),
  free('pcl5', 'PCL-5', 'PSYCHOLOGY', 'US VA National Center for PTSD'),
  free('nrs_pain', 'NRS / VAS pain', 'GENERAL'),
  free('pasi', 'PASI', 'DERMATOLOGY', 'Fredriksson & Pettersson 1978'),
  free('easi', 'EASI', 'DERMATOLOGY', 'Hanifin 2001'),
  free('scorad', 'SCORAD', 'DERMATOLOGY', 'ETFAD 1993'),
  free('salt', 'SALT', 'DERMATOLOGY', 'Olsen 2004'),
  free('vasi', 'VASI', 'DERMATOLOGY', 'Hamzavi 2004'),
  free('masi', 'MASI', 'DERMATOLOGY', 'Kimbrough-Green 1994'),
  free('mmasi', 'mMASI', 'DERMATOLOGY', 'Pandya 2011'),
  free('napsi', 'NAPSI', 'DERMATOLOGY', 'Rich & Scher 2003'),
  free('ihs4', 'IHS4', 'DERMATOLOGY', 'Zouboulis 2017'),
  free('uas7', 'UAS7', 'DERMATOLOGY'),
  free('fitzpatrick', 'Fitzpatrick phototype', 'DERMATOLOGY'),
  free('nrs2002', 'NRS-2002', 'NUTRITION'),
  free('sga', 'SGA (Detsky)', 'NUTRITION'),
  free('glim', 'GLIM', 'NUTRITION'),
  free('idrs', 'IDRS', 'NUTRITION'),
  free('dmft', 'DMFT / dmft', 'DENTISTRY'),
  free('icdas2', 'ICDAS II', 'DENTISTRY'),
  free('aap_efp_2017', '2017 AAP/EFP staging', 'DENTISTRY', 'Tonetti 2018'),
  free('miller_mobility', 'Miller mobility', 'DENTISTRY'),
  free('glickman_furcation', 'Glickman furcation', 'DENTISTRY'),
  free('angle', 'Angle classification', 'DENTISTRY'),
  free('black', "Black's classification", 'DENTISTRY'),
  free('kennedy', 'Kennedy classification', 'DENTISTRY'),
  free('frankl', 'Frankl behaviour rating', 'DENTISTRY'),
  free('koos', 'KOOS', 'PHYSIOTHERAPY'),
  free('hoos', 'HOOS', 'PHYSIOTHERAPY'),
  free('lefs', 'LEFS', 'PHYSIOTHERAPY'),
  free('psfs', 'PSFS', 'PHYSIOTHERAPY'),
  free('berg', 'Berg Balance', 'PHYSIOTHERAPY'),
  free('tug', 'TUG', 'PHYSIOTHERAPY', 'Shumway-Cook 2000'),
  free('tenmwt', '10MWT', 'PHYSIOTHERAPY'),
  free('sixmwt', '6MWT', 'PHYSIOTHERAPY'),
  free('sts30', '30-s sit-to-stand', 'PHYSIOTHERAPY'),
  free('barthel', 'Barthel Index', 'PHYSIOTHERAPY'),
  free('mas', 'Modified Ashworth', 'PHYSIOTHERAPY'),
  free('mmt', 'MMT / Oxford', 'PHYSIOTHERAPY'),
  // ── disabled until a human records permission / licence ──
  permission('scoff', 'SCOFF', 'NUTRITION'),
  permission('mna_sf', 'MNA-SF', 'NUTRITION'),
  permission('must', 'MUST', 'NUTRITION'),
  permission('pasi_monetised', 'PASI (monetised use)', 'DERMATOLOGY'),
  permission('iotn', 'IOTN', 'DENTISTRY'),
  permission('par', 'PAR', 'DENTISTRY'),
  permission('ohip14', 'OHIP-14', 'DENTISTRY'),
  permission('core_om', 'CORE-OM', 'PSYCHOLOGY'),
  permission('ors_srs', 'ORS / SRS', 'PSYCHOLOGY'),
  permission('ybocs', 'Y-BOCS', 'PSYCHOLOGY'),
  permission('odi', 'ODI', 'PHYSIOTHERAPY'),
  permission('ndi', 'NDI', 'PHYSIOTHERAPY'),
  permission('dash', 'DASH / QuickDASH', 'PHYSIOTHERAPY'),
  permission('tfeq', 'Three-Factor Eating Questionnaire', 'NUTRITION'),
  permission('poem', 'POEM', 'DERMATOLOGY'),
  // ── disabled, licensed / restricted ──
  licensed('dlqi', 'DLQI', 'DERMATOLOGY'),
  licensed('pg_sga', 'PG-SGA', 'NUTRITION'),
  licensed('mmse', 'MMSE / MMSE-2', 'PSYCHOLOGY'),
  licensed('moca', 'MoCA', 'PSYCHOLOGY'),
  licensed('bdi2', 'BDI-II', 'PSYCHOLOGY'),
  licensed('bai', 'BAI', 'PSYCHOLOGY'),
  licensed('wechsler_intelligence', 'WAIS / WISC / WPPSI', 'PSYCHOLOGY'),
  licensed('wms', 'WMS', 'PSYCHOLOGY'),
  licensed('mmpi', 'MMPI', 'PSYCHOLOGY'),
  licensed('mcmi', 'MCMI', 'PSYCHOLOGY'),
  licensed('pai', 'PAI', 'PSYCHOLOGY'),
  licensed('neo_pi', 'NEO-PI', 'PSYCHOLOGY'),
  licensed('conners', 'Conners', 'PSYCHOLOGY'),
  licensed('vineland', 'Vineland', 'PSYCHOLOGY'),
  licensed('ados2', 'ADOS-2', 'PSYCHOLOGY'),
  licensed('womac', 'WOMAC', 'PHYSIOTHERAPY'),
  licensed('sf36', 'SF-36 / SF-12', 'GENERAL'),
  licensed('eq5d', 'EQ-5D', 'GENERAL'),
  licensed('fim', 'FIM', 'PHYSIOTHERAPY'),
  licensed('braden', 'Braden', 'GENERAL'),
];

/** Brief §7.0.13: renders only when enabled and FREE, or with a customer licence on record. */
export const renderable = (r: { enabled: boolean; licenceStatus: LicenceStatus; customerLicenceRef: string | null }) =>
  r.enabled && (r.licenceStatus === 'FREE' || (r.customerLicenceRef !== null && r.customerLicenceRef.trim() !== ''));
