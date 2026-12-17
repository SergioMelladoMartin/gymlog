/** Option D: two circles and a short bar, turned to the same -45° as the previous dumbbell.
 *  Proportions follow the reference mark (circles, a gap, then the bar). */

export const LOGO_VIEWBOX = 24;
export const LOGO_ROTATION = 'rotate(-45 12 12)';

export const LOGO_CIRCLES = [
  { cx: 5.05, cy: 12, r: 2.11 },
  { cx: 18.95, cy: 12, r: 2.11 },
] as const;

export const LOGO_BAR = { x: 7.39, y: 11.37, width: 9.22, height: 1.26, rx: 0.63 };
