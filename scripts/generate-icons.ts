/**
 * Generates the favicon and PWA PNG icons (any, maskable, and opaque Apple touch icon)
 * from the option-D mark: two circles and a short bar, rotated -45°.
 * Run: npm run generate-icons
 */
import sharp from 'sharp';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LOGO_BAR, LOGO_CIRCLES, LOGO_ROTATION } from '../src/components/logoMark';

const root = join(import.meta.dirname, '..');
const outDir = join(root, 'public/icons');
mkdirSync(outDir, { recursive: true });

function buildIconSvg({
  rounded,
  scale,
  border,
}: {
  rounded: boolean;
  scale: number;
  border: boolean;
}): Buffer {
  const rx = rounded ? 112 : 0;
  const borderRect = border
    ? `<rect x="6" y="6" width="500" height="500" rx="${rounded ? 106 : 0}" fill="none" stroke="#a3e635" stroke-opacity="0.22" stroke-width="6"/>`
    : '';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <defs>
    <radialGradient id="bg-glow" cx="30%" cy="22%" r="78%">
      <stop offset="0%" stop-color="#222a16"/>
      <stop offset="55%" stop-color="#13151d"/>
      <stop offset="100%" stop-color="#0b0c12"/>
    </radialGradient>
    <linearGradient id="lime-grad" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#bef264"/>
      <stop offset="55%" stop-color="#a3e635"/>
      <stop offset="100%" stop-color="#84cc16"/>
    </linearGradient>
  </defs>
  <rect width="512" height="512" rx="${rx}" fill="url(#bg-glow)"/>
  ${borderRect}
  <g transform="translate(256 256) scale(${scale}) translate(-12 -12)" fill="url(#lime-grad)">
    <g transform="${LOGO_ROTATION}">
      <circle cx="${LOGO_CIRCLES[0].cx}" cy="${LOGO_CIRCLES[0].cy}" r="${LOGO_CIRCLES[0].r}"/>
      <rect x="${LOGO_BAR.x}" y="${LOGO_BAR.y}" width="${LOGO_BAR.width}" height="${LOGO_BAR.height}" rx="${LOGO_BAR.rx}"/>
      <circle cx="${LOGO_CIRCLES[1].cx}" cy="${LOGO_CIRCLES[1].cy}" r="${LOGO_CIRCLES[1].r}"/>
    </g>
  </g>
</svg>`;
  return Buffer.from(svg, 'utf8');
}

writeFileSync(join(root, 'public/favicon.svg'), buildIconSvg({ rounded: true, scale: 16.2, border: true }).toString('utf8'));
console.log('Wrote favicon.svg');

// Standard icons ("purpose": "any") — rounded squircle with generous inner padding.
const anySvg = buildIconSvg({ rounded: true, scale: 16.2, border: true });
for (const size of [192, 512]) {
  await sharp(anySvg, { density: 300 })
    .resize(size, size)
    .png()
    .toFile(join(outDir, `icon-${size}.png`));
  console.log(`Wrote icon-${size}.png`);
}

// Maskable icon for Android adaptive icons — full-bleed opaque square with
// mark scaled comfortably inside the 80% W3C safe circle.
const maskableSvg = buildIconSvg({ rounded: false, scale: 13.0, border: false });
await sharp(maskableSvg, { density: 300 })
  .resize(512, 512)
  .png()
  .toFile(join(outDir, 'icon-maskable-512.png'));
console.log('Wrote icon-maskable-512.png');

// Apple touch icon (180x180) — full-bleed opaque square so iOS applies its
// own squircle mask cleanly without filling transparent corners in black.
const appleSvg = buildIconSvg({ rounded: false, scale: 15.0, border: false });
await sharp(appleSvg, { density: 300 })
  .resize(180, 180)
  .png()
  .toFile(join(outDir, 'apple-touch-icon.png'));
console.log('Wrote apple-touch-icon.png');
