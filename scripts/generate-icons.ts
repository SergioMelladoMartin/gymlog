/**
 * Generates the favicon and PWA PNG icons (any, maskable, and opaque Apple touch icon)
 * from option C: a chunky black dumbbell on flat lime, rotated -45°.
 * Run: npm run generate-icons
 */
import sharp from 'sharp';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LOGO_BAR, LOGO_INK, LOGO_LIME, LOGO_PLATES, LOGO_ROTATION } from '../src/components/logoMark';

const root = join(import.meta.dirname, '..');
const outDir = join(root, 'public/icons');
mkdirSync(outDir, { recursive: true });

const plates = LOGO_PLATES.map(
  (plate) =>
    `<rect x="${plate.x}" y="${plate.y}" width="${plate.width}" height="${plate.height}" rx="${plate.rx}"/>`,
).join('');

function buildIconSvg({
  rounded,
  scale,
}: {
  rounded: boolean;
  scale: number;
}): Buffer {
  const rx = rounded ? 112 : 0;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <rect width="512" height="512" rx="${rx}" fill="${LOGO_LIME}"/>
  <g transform="translate(256 256) scale(${scale}) translate(-12 -12)" fill="${LOGO_INK}">
    <g transform="${LOGO_ROTATION}">
      <rect x="${LOGO_BAR.x}" y="${LOGO_BAR.y}" width="${LOGO_BAR.width}" height="${LOGO_BAR.height}" rx="${LOGO_BAR.rx}"/>
      ${plates}
    </g>
  </g>
</svg>`;
  return Buffer.from(svg, 'utf8');
}

writeFileSync(join(root, 'public/favicon.svg'), buildIconSvg({ rounded: true, scale: 15.5 }).toString('utf8'));
console.log('Wrote favicon.svg');

// Standard icons ("purpose": "any") — rounded squircle, wide margin around the mark.
const anySvg = buildIconSvg({ rounded: true, scale: 15.5 });
for (const size of [192, 512]) {
  await sharp(anySvg, { density: 300 })
    .resize(size, size)
    .png()
    .toFile(join(outDir, `icon-${size}.png`));
  console.log(`Wrote icon-${size}.png`);
}

// Maskable icon — full-bleed opaque square, mark inside the 80% safe circle.
const maskableSvg = buildIconSvg({ rounded: false, scale: 12.5 });
await sharp(maskableSvg, { density: 300 })
  .resize(512, 512)
  .png()
  .toFile(join(outDir, 'icon-maskable-512.png'));
console.log('Wrote icon-maskable-512.png');

// Apple touch icon — opaque square so iOS can mask it without black corners.
const appleSvg = buildIconSvg({ rounded: false, scale: 14.5 });
await sharp(appleSvg, { density: 300 })
  .resize(180, 180)
  .png()
  .toFile(join(outDir, 'apple-touch-icon.png'));
console.log('Wrote apple-touch-icon.png');
