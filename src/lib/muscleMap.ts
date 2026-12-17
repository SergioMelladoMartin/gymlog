/** Maps FitNotes category names onto body-map regions.
 *  "Pierna" stays one block: quads, hamstrings, glutes and calves share it.
 *  Cardio is reported beside the figure, never painted on it. */

import { foldText } from './text';

export type MuscleRegion =
  | 'chest'
  | 'back'
  | 'shoulders'
  | 'biceps'
  | 'triceps'
  | 'forearms'
  | 'core'
  | 'legs';

export const MUSCLE_REGIONS: MuscleRegion[] = [
  'chest',
  'back',
  'shoulders',
  'biceps',
  'triceps',
  'forearms',
  'core',
  'legs',
];

const ALIASES: Record<MuscleRegion, string[]> = {
  chest: ['pecho', 'chest', 'pectoral', 'pectorals', 'pecs'],
  back: ['espalda', 'back', 'dorsal', 'dorsales', 'lats'],
  shoulders: ['hombro', 'hombros', 'shoulder', 'shoulders', 'deltoides', 'delts'],
  biceps: ['biceps', 'bicep'],
  triceps: ['triceps', 'tricep'],
  forearms: ['antebrazo', 'antebrazos', 'forearm', 'forearms'],
  core: ['core', 'abs', 'abdos', 'abdominales', 'abdominal', 'abdomen'],
  // One block on purpose — do not split Pierna into separate zones.
  legs: [
    'pierna', 'piernas', 'leg', 'legs',
    'cuadriceps', 'quads', 'quadriceps',
    'femoral', 'femorales', 'isquios', 'hamstrings', 'hamstring',
    'gluteo', 'gluteos', 'glutes',
    'gemelos', 'gemelo', 'calves', 'calf', 'pantorrilla', 'pantorrillas',
  ],
};

const CARDIO = ['cardio', 'cardiovascular'];

export interface CategoryStat {
  id: number;
  name: string;
  set_count: number;
  volume: number;
}

export interface RegionStat {
  sets: number;
  volume: number;
  names: string[];
}

export function normalizeCategoryName(name: string): string {
  return foldText(name);
}

/** Cardio groups log time + distance instead of weight × reps. Matched on the
 *  folded name, so "cardio", "CARDIO" or "Cárdio" all count. */
export function isCardioCategory(name: string | null | undefined): boolean {
  return !!name && CARDIO.includes(foldText(name));
}

export function regionForCategory(name: string): MuscleRegion | 'cardio' | null {
  const n = normalizeCategoryName(name);
  if (!n) return null;
  if (CARDIO.includes(n)) return 'cardio';
  for (const region of MUSCLE_REGIONS) {
    if (ALIASES[region].includes(n)) return region;
  }
  return null;
}

export function emptyRegions(): Record<MuscleRegion, RegionStat> {
  return {
    chest: { sets: 0, volume: 0, names: [] },
    back: { sets: 0, volume: 0, names: [] },
    shoulders: { sets: 0, volume: 0, names: [] },
    biceps: { sets: 0, volume: 0, names: [] },
    triceps: { sets: 0, volume: 0, names: [] },
    forearms: { sets: 0, volume: 0, names: [] },
    core: { sets: 0, volume: 0, names: [] },
    legs: { sets: 0, volume: 0, names: [] },
  };
}

export function aggregateMuscles(categories: CategoryStat[]): {
  regions: Record<MuscleRegion, RegionStat>;
  cardio: { sets: number; volume: number };
  other: string[];
} {
  const regions = emptyRegions();
  const cardio = { sets: 0, volume: 0 };
  const other: string[] = [];
  for (const c of categories) {
    const region = regionForCategory(c.name);
    if (region === 'cardio') {
      cardio.sets += c.set_count;
      cardio.volume += c.volume;
      continue;
    }
    if (!region) {
      other.push(c.name);
      continue;
    }
    regions[region].sets += c.set_count;
    regions[region].volume += c.volume;
    regions[region].names.push(c.name);
  }
  return { regions, cardio, other };
}

/** 0 = nothing trained, 4 = the busiest zone in this period. */
export function intensityLevel(value: number, max: number): 0 | 1 | 2 | 3 | 4 {
  if (value <= 0 || max <= 0) return 0;
  const ratio = value / max;
  if (ratio > 0.75) return 4;
  if (ratio > 0.5) return 3;
  if (ratio > 0.25) return 2;
  return 1;
}
