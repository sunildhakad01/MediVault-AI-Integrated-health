// CuratedHighSeverityProvider data (brief §7.0.9). Seeded ONLY with the drug pairs named in
// the audit: warfarin + fluconazole/amiodarone/azithromycin/aspirin/NSAIDs; MAOI +
// serotonergic agents; SSRI + triptan; ACE inhibitor + ARB; statin + gemfibrozil;
// methotrexate + NSAIDs; opioid + benzodiazepine. Pairs from a published high-priority DDI
// list are added only from a file the human places in data/drug/ with its citation.
//
// A class is defined by the WHO ATC group named on it; the member list is the ingredient
// (INN) names used to recognise that group in free-text drug names until brand → ingredient
// normalisation from human-supplied drug_products files exists. Member lists await clinical
// review (reviewedBy null) and are never shown as complete.

export interface DrugClass {
  id: string;
  label: string;
  /** WHO ATC group(s) that define the class. */
  atc: readonly string[];
  /** Ingredient (INN) names; matched as whole words in normalised drug text. */
  members: readonly string[];
  /** Other words a clinician may write for the class in an allergy entry. */
  aliases: readonly string[];
}

export const CLASSES: Readonly<Record<string, DrugClass>> = {
  nsaid: {
    id: 'nsaid',
    label: 'NSAIDs',
    atc: ['M01A'],
    members: [
      'ibuprofen',
      'naproxen',
      'diclofenac',
      'aceclofenac',
      'ketoprofen',
      'flurbiprofen',
      'indometacin',
      'indomethacin',
      'piroxicam',
      'meloxicam',
      'mefenamic acid',
      'ketorolac',
      'etodolac',
      'nimesulide',
      'celecoxib',
      'etoricoxib',
    ],
    aliases: ['nsaid', 'nsaids', 'non-steroidal anti-inflammatory'],
  },
  ssri: {
    id: 'ssri',
    label: 'SSRIs',
    atc: ['N06AB'],
    members: ['fluoxetine', 'sertraline', 'paroxetine', 'citalopram', 'escitalopram', 'fluvoxamine'],
    aliases: ['ssri', 'ssris'],
  },
  triptan: {
    id: 'triptan',
    label: 'Triptans',
    atc: ['N02CC'],
    members: ['sumatriptan', 'rizatriptan', 'zolmitriptan', 'naratriptan', 'eletriptan', 'almotriptan', 'frovatriptan'],
    aliases: ['triptan', 'triptans'],
  },
  maoi: {
    id: 'maoi',
    label: 'MAO inhibitors',
    atc: ['N06AF', 'N06AG'],
    members: ['phenelzine', 'tranylcypromine', 'isocarboxazid', 'moclobemide'],
    aliases: ['maoi', 'maois', 'mao inhibitor'],
  },
  serotonergic: {
    id: 'serotonergic',
    label: 'Serotonergic agents',
    atc: ['N06AB', 'N06AX16', 'N06AX21', 'N06AA04', 'N02AX02', 'N02AB02', 'N07BC02', 'N02CC'],
    members: [
      'fluoxetine',
      'sertraline',
      'paroxetine',
      'citalopram',
      'escitalopram',
      'fluvoxamine',
      'venlafaxine',
      'duloxetine',
      'clomipramine',
      'tramadol',
      'pethidine',
      'methadone',
      'sumatriptan',
      'rizatriptan',
      'zolmitriptan',
      'naratriptan',
      'eletriptan',
      'almotriptan',
      'frovatriptan',
    ],
    aliases: [],
  },
  acei: {
    id: 'acei',
    label: 'ACE inhibitors',
    atc: ['C09AA'],
    members: [
      'enalapril',
      'lisinopril',
      'ramipril',
      'perindopril',
      'captopril',
      'fosinopril',
      'quinapril',
      'benazepril',
      'trandolapril',
    ],
    aliases: ['ace inhibitor', 'ace inhibitors', 'acei'],
  },
  arb: {
    id: 'arb',
    label: 'Angiotensin receptor blockers',
    atc: ['C09CA'],
    members: [
      'losartan',
      'valsartan',
      'telmisartan',
      'olmesartan',
      'irbesartan',
      'candesartan',
      'azilsartan',
      'eprosartan',
    ],
    aliases: ['arb', 'arbs', 'sartan', 'sartans'],
  },
  statin: {
    id: 'statin',
    label: 'Statins',
    atc: ['C10AA'],
    members: [
      'atorvastatin',
      'rosuvastatin',
      'simvastatin',
      'pravastatin',
      'lovastatin',
      'fluvastatin',
      'pitavastatin',
    ],
    aliases: ['statin', 'statins'],
  },
  opioid: {
    id: 'opioid',
    label: 'Opioids',
    atc: ['N02A', 'N07BC'],
    members: [
      'morphine',
      'codeine',
      'tramadol',
      'tapentadol',
      'oxycodone',
      'hydromorphone',
      'hydrocodone',
      'fentanyl',
      'buprenorphine',
      'methadone',
      'pethidine',
    ],
    aliases: ['opioid', 'opioids', 'opiate', 'opiates'],
  },
  benzodiazepine: {
    id: 'benzodiazepine',
    label: 'Benzodiazepines',
    atc: ['N05BA', 'N05CD'],
    members: [
      'diazepam',
      'lorazepam',
      'alprazolam',
      'clonazepam',
      'chlordiazepoxide',
      'oxazepam',
      'temazepam',
      'nitrazepam',
      'midazolam',
      'clobazam',
    ],
    aliases: ['benzodiazepine', 'benzodiazepines', 'benzo', 'benzos'],
  },
};

export type Matcher = { ingredient: string } | { class: keyof typeof CLASSES };

export interface CuratedPair {
  id: string;
  a: Matcher;
  b: Matcher;
  /** All audit-named pairs are high severity: major = interrupt, reason required. */
  severity: 'major';
  message: string;
}

const ing = (ingredient: string): Matcher => ({ ingredient });
const cls = (c: keyof typeof CLASSES): Matcher => ({ class: c });

export const CURATED_PAIRS: readonly CuratedPair[] = [
  {
    id: 'warfarin+fluconazole',
    a: ing('warfarin'),
    b: ing('fluconazole'),
    severity: 'major',
    message: 'Warfarin with fluconazole: raised INR and bleeding risk',
  },
  {
    id: 'warfarin+amiodarone',
    a: ing('warfarin'),
    b: ing('amiodarone'),
    severity: 'major',
    message: 'Warfarin with amiodarone: raised INR and bleeding risk',
  },
  {
    id: 'warfarin+azithromycin',
    a: ing('warfarin'),
    b: ing('azithromycin'),
    severity: 'major',
    message: 'Warfarin with azithromycin: raised INR and bleeding risk',
  },
  {
    id: 'warfarin+aspirin',
    a: ing('warfarin'),
    b: ing('aspirin'),
    severity: 'major',
    message: 'Warfarin with aspirin: bleeding risk',
  },
  {
    id: 'warfarin+nsaid',
    a: ing('warfarin'),
    b: cls('nsaid'),
    severity: 'major',
    message: 'Warfarin with an NSAID: bleeding risk',
  },
  {
    id: 'maoi+serotonergic',
    a: cls('maoi'),
    b: cls('serotonergic'),
    severity: 'major',
    message: 'MAO inhibitor with a serotonergic agent: serotonin syndrome risk',
  },
  {
    id: 'ssri+triptan',
    a: cls('ssri'),
    b: cls('triptan'),
    severity: 'major',
    message: 'SSRI with a triptan: serotonin syndrome risk',
  },
  {
    id: 'acei+arb',
    a: cls('acei'),
    b: cls('arb'),
    severity: 'major',
    message: 'ACE inhibitor with an ARB: hyperkalaemia, hypotension and renal impairment risk',
  },
  {
    id: 'statin+gemfibrozil',
    a: cls('statin'),
    b: ing('gemfibrozil'),
    severity: 'major',
    message: 'Statin with gemfibrozil: myopathy and rhabdomyolysis risk',
  },
  {
    id: 'methotrexate+nsaid',
    a: ing('methotrexate'),
    b: cls('nsaid'),
    severity: 'major',
    message: 'Methotrexate with an NSAID: methotrexate toxicity risk',
  },
  {
    id: 'opioid+benzodiazepine',
    a: cls('opioid'),
    b: cls('benzodiazepine'),
    severity: 'major',
    message: 'Opioid with a benzodiazepine: respiratory depression risk',
  },
];

export const CURATED_SOURCE = {
  name: 'CuratedHighSeverityProvider',
  scope: 'Audit-named high-severity pairs only; not a complete interaction database',
  reviewedBy: null as string | null,
  pendingClinicalReview: true,
} as const;
