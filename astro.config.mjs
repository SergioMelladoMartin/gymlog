// @ts-check
import { defineConfig } from 'astro/config';
import react from '@astrojs/react';
import tailwindcss from '@tailwindcss/vite';
import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Every file under `dir`, as paths relative to it.
 * @param {string} dir
 * @param {string} [base]
 * @returns {Promise<string[]>}
 */
async function walk(dir, base = dir) {
  /** @type {string[]} */
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...await walk(full, base));
    else out.push(relative(base, full).split(sep).join('/'));
  }
  return out;
}

/** What the service worker downloads at install time: every page shell plus
 *  the JS and CSS they load. Left out on purpose: sqlite's worker/OPFS-proxy
 *  scripts (never loaded: the DB runs on the main thread) and the font
 *  subsets (the browser only fetches the ones it needs; cached on first use).
 *  The sqlite .wasm is added separately below.
 *  @param {string} file */
function shouldPrecache(file) {
  if (file === 'sw.js') return false;
  if (/sqlite3-(worker1|opfs-async-proxy)/.test(file)) return false;
  return /\.(html|js|css|webmanifest)$/.test(file) || file === 'favicon.svg' || file.startsWith('icons/');
}

/** "day/index.html" → "/day", "index.html" → "/".
 *  @param {string} file */
function toUrl(file) {
  if (file === 'index.html') return '/';
  if (file.endsWith('/index.html')) return '/' + file.slice(0, -'/index.html'.length);
  return '/' + file;
}

/** Stamps the built service worker with the precache list and a build id
 *  derived from the content of those files, so any deploy that changes a
 *  page or an asset also changes sw.js and browsers pick the update up.
 *  @returns {import('astro').AstroIntegration} */
function swPrecache() {
  return {
    name: 'sw-precache',
    hooks: {
      'astro:build:done': async ({ dir, logger }) => {
        const root = fileURLToPath(dir);
        const everything = await walk(root);
        const files = everything.filter(shouldPrecache);
        // sqlite emits two identical ~860 KB .wasm files (one for its unused
        // worker build). Precache only the one the app's own JS asks for —
        // without it nothing works offline, since every page opens the DB.
        const scripts = await Promise.all(
          files.filter((f) => f.endsWith('.js')).map((f) => readFile(join(root, f), 'utf8')),
        );
        for (const wasm of everything.filter((f) => f.endsWith('.wasm'))) {
          const name = wasm.slice(wasm.lastIndexOf('/') + 1);
          if (scripts.some((src) => src.includes(name))) files.push(wasm);
        }
        files.sort();
        const hash = createHash('sha256');
        for (const f of files) {
          hash.update(f);
          hash.update(await readFile(join(root, f)));
        }
        const buildId = hash.digest('hex').slice(0, 12);
        const swPath = join(root, 'sw.js');
        const sw = await readFile(swPath, 'utf8');
        if (!sw.includes("'__BUILD_ID__'") || !sw.includes('/*__PRECACHE__*/ []')) {
          throw new Error('sw-precache: placeholders not found in public/sw.js');
        }
        await writeFile(
          swPath,
          sw
            .replace("'__BUILD_ID__'", JSON.stringify(buildId))
            .replace('/*__PRECACHE__*/ []', JSON.stringify(files.map(toUrl))),
        );
        logger.info(`service worker ${buildId}: ${files.length} files precached`);
      },
    },
  };
}

// Fully static: no server, no API routes. All data lives in the user's
// browser (sqlite-wasm + OPFS) and syncs to their Google Drive.
export default defineConfig({
  output: 'static',
  integrations: [react(), swPrecache()],
  // 'hover' instead of 'load': with 'load', pages like the diary (dozens of
  // unique /day?d=… hrefs, all resolving to the same static shell) fired a
  // prefetch per link on every page load. Hover/touchstart is still ~instant
  // for a static site and costs one request per *intended* navigation.
  prefetch: { prefetchAll: true, defaultStrategy: 'hover' },
  vite: {
    plugins: [tailwindcss()],
    // sqlite-wasm ships a .wasm asset; keep it untouched by the bundler.
    optimizeDeps: { exclude: ['@sqlite.org/sqlite-wasm'] },
    worker: { format: 'es' },
  },
});
