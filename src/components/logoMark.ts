/** Option C: a chunky dumbbell, turned to the same -45° as the previous mark.
 *  Proportions follow the reference (taller inner plates, shorter outer plates, thick bar). */

export const LOGO_ROTATION = 'rotate(-45 12 12)';

/** Flat lime from the reference, used on the app icon background. */
export const LOGO_LIME = '#c6f53a';
export const LOGO_INK = '#111111';

export const LOGO_BAR = { x: 5.04, y: 10.62, width: 13.92, height: 2.76, rx: 1.24 };

export const LOGO_PLATES = [
  { x: 2.96, y: 8.17, width: 1.77, height: 7.66, rx: 0.56 },
  { x: 5.04, y: 6.96, width: 2.68, height: 10.08, rx: 0.7 },
  { x: 16.28, y: 6.96, width: 2.68, height: 10.08, rx: 0.7 },
  { x: 19.27, y: 8.17, width: 1.77, height: 7.66, rx: 0.56 },
] as const;
