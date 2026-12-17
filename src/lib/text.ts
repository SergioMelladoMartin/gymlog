/** Lower-cased and stripped of diacritics, so "triceps" finds "Tríceps". */
export function foldText(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}
