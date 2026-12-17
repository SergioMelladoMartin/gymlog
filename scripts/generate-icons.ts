/**
 * Generates PWA PNG icons (any, maskable, and opaque Apple touch icon)
 * from the master dumbbell geometry.
 * Run: npm run generate-icons
 */
import sharp from 'sharp';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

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
  <g transform="translate(256 256) rotate(-45) scale(${scale}) translate(-12 -12)" fill="url(#lime-grad)">
    <rect x="7.6" y="10.65" width="8.8" height="2.7" rx="0.8"/>
    <rect x="5.4" y="6.3" width="2.9" height="11.4" rx="1.25"/>
    <rect x="15.7" y="6.3" width="2.9" height="11.4" rx="1.25"/>
    <rect x="2.4" y="8.1" width="2.4" height="7.8" rx="1.1"/>
    <rect x="19.2" y="8.1" width="2.4" height="7.8" rx="1.1"/>
    <rect x="1.0" y="10.75" width="1.1" height="2.5" rx="0.55"/>
    <rect x="21.9" y="10.75" width="1.1" height="2.5" rx="0.55"/>
  </g>
</svg>`;
  return Buffer.from(svg, 'utf8');
}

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
// dumbbell scaled comfortably inside the 80% W3C safe circle.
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
