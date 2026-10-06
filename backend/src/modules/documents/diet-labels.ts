// Patient-facing labels of the diet plan PDF (brief §7.1: "Rendered PDF in patient's language
// (en/hi) with household measures"). The Hindi text is a draft awaiting a human translator's
// review (brief §4.8) — the same status as the web app's messages/hi.json.

export const DIET_LABELS_META = { hi: { needsReview: true, reviewedBy: null as string | null } };

type Labels = {
  title: (v: number) => string;
  reason: string;
  pattern: string;
  schedule: string;
  columns: [string, string, string, string, string];
  targets: string;
  target: Record<'energyKcal' | 'proteinG' | 'carbsG' | 'fatG' | 'fibreG' | 'fluidMl' | 'goalWeightKg', string>;
  perDay: string;
  instructions: string;
  rule: Record<'RESTRICTION' | 'SUBSTITUTION' | 'SUPPLEMENT' | 'BEHAVIOURAL', string>;
  exercise: string;
  followUp: string;
  slots: Record<'EARLY_MORNING' | 'BREAKFAST' | 'MID_MORNING' | 'LUNCH' | 'EVENING' | 'DINNER' | 'BEDTIME', string>;
  units: Record<'roti' | 'katori' | 'glass' | 'cup' | 'teaspoon' | 'tablespoon' | 'bowl' | 'piece' | 'handful', string>;
  patterns: Record<'VEGETARIAN' | 'VEGAN' | 'JAIN' | 'EGGETARIAN' | 'NON_VEGETARIAN', string>;
  grams: string;
};

export const DIET_LABELS: Record<'en' | 'hi', Labels> = {
  en: {
    title: (v) => `Diet plan — version ${v}`,
    reason: 'Reason for change',
    pattern: 'Dietary pattern',
    schedule: 'Daily schedule',
    columns: ['Time', 'Meal', 'Food', 'Portion', 'Alternatives'],
    targets: 'Targets',
    target: {
      energyKcal: 'Energy',
      proteinG: 'Protein',
      carbsG: 'Carbohydrate',
      fatG: 'Fat',
      fibreG: 'Fibre',
      fluidMl: 'Fluid',
      goalWeightKg: 'Goal weight',
    },
    perDay: 'per day',
    instructions: 'Instructions',
    rule: { RESTRICTION: 'Avoid / limit', SUBSTITUTION: 'Swap', SUPPLEMENT: 'Supplement', BEHAVIOURAL: 'Habit' },
    exercise: 'Exercise',
    followUp: 'Next visit',
    slots: {
      EARLY_MORNING: 'Early morning',
      BREAKFAST: 'Breakfast',
      MID_MORNING: 'Mid-morning',
      LUNCH: 'Lunch',
      EVENING: 'Evening',
      DINNER: 'Dinner',
      BEDTIME: 'Bedtime',
    },
    units: {
      roti: 'roti',
      katori: 'katori',
      glass: 'glass',
      cup: 'cup',
      teaspoon: 'teaspoon',
      tablespoon: 'tablespoon',
      bowl: 'bowl',
      piece: 'piece',
      handful: 'handful',
    },
    patterns: {
      VEGETARIAN: 'Vegetarian',
      VEGAN: 'Vegan',
      JAIN: 'Jain',
      EGGETARIAN: 'Eggetarian',
      NON_VEGETARIAN: 'Non-vegetarian',
    },
    grams: 'g',
  },
  hi: {
    title: (v) => `आहार योजना — संस्करण ${v}`,
    reason: 'बदलाव का कारण',
    pattern: 'आहार का प्रकार',
    schedule: 'दैनिक आहार सारणी',
    columns: ['समय', 'भोजन', 'खाद्य पदार्थ', 'मात्रा', 'विकल्प'],
    targets: 'लक्ष्य',
    target: {
      energyKcal: 'ऊर्जा',
      proteinG: 'प्रोटीन',
      carbsG: 'कार्बोहाइड्रेट',
      fatG: 'वसा',
      fibreG: 'रेशा (फ़ाइबर)',
      fluidMl: 'तरल',
      goalWeightKg: 'लक्ष्य वज़न',
    },
    perDay: 'प्रतिदिन',
    instructions: 'निर्देश',
    rule: { RESTRICTION: 'परहेज़ / कम करें', SUBSTITUTION: 'बदलें', SUPPLEMENT: 'पूरक', BEHAVIOURAL: 'आदत' },
    exercise: 'व्यायाम',
    followUp: 'अगली मुलाक़ात',
    slots: {
      EARLY_MORNING: 'सुबह जल्दी',
      BREAKFAST: 'नाश्ता',
      MID_MORNING: 'दोपहर से पहले',
      LUNCH: 'दोपहर का भोजन',
      EVENING: 'शाम',
      DINNER: 'रात का भोजन',
      BEDTIME: 'सोने से पहले',
    },
    units: {
      roti: 'रोटी',
      katori: 'कटोरी',
      glass: 'गिलास',
      cup: 'कप',
      teaspoon: 'छोटा चम्मच',
      tablespoon: 'बड़ा चम्मच',
      bowl: 'कटोरा',
      piece: 'टुकड़ा',
      handful: 'मुट्ठी',
    },
    patterns: {
      VEGETARIAN: 'शाकाहारी',
      VEGAN: 'वीगन',
      JAIN: 'जैन',
      EGGETARIAN: 'अंडाहारी',
      NON_VEGETARIAN: 'मांसाहारी',
    },
    grams: 'ग्राम',
  },
};
