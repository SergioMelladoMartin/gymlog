// Browser-side SQLite over the native FitNotes file.
//
//   [Drive]  ← blob sync (debounced)
//     ↓↑
//   [OPFS]   — working copy, persists across sessions
//     ↓↑
//   [WASM]   — @sqlite.org/sqlite-wasm, in memory on the main thread
//              (queries are synchronous; the file is a few hundred KB)
//
// The database is the literal FitNotes `.fitnotes` SQLite file, untouched.
// We can round-trip it to the user's phone and back.

import sqlite3InitModule, {
  type Database,
  type Sqlite3Static,
} from '@sqlite.org/sqlite-wasm';
import {
  deleteBlobFromDrive, getRemoteMeta, isNetworkError, pullBlobFromDrive, pushBlobToDrive,
  type RemoteFile,
} from './drive';
import { ensureDriveAccess, hasAccount, hasValidToken, renewAccess } from './auth';
import {
  backupDelete, backupRead, backupWrite, conflictCount, conflictDelete, conflictDeleteAll, conflictList, conflictWrite,
  type ConflictCopy,
} from './localBackup';
import { md5Hex } from './md5';
import { mergeDatabases, mergedAnything, type MergeResult } from './merge';

const OPFS_NAME = '/gymlog.fitnotes';
const LS_REMOTE_META = 'gymlog-drive-meta';
// Written by older versions; only ever removed now.
const LS_LOCAL_HASH = 'gymlog-local-hash';

type RemoteMeta = { modifiedTime: string; size: number };

function readStoredMeta(): RemoteMeta | null {
  try {
    const raw = localStorage.getItem(LS_REMOTE_META);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}
function writeStoredMeta(meta: RemoteMeta | null) {
  try {
    if (meta) localStorage.setItem(LS_REMOTE_META, JSON.stringify(meta));
    else localStorage.removeItem(LS_REMOTE_META);
  } catch {}
}

/** Persist bytes to OPFS + the IndexedDB mirror. This runs after every edit,
 *  so it does no hashing: nothing ever read the SHA-256 it used to store. */
async function persistLocalBytes(bytes: Uint8Array): Promise<void> {
  await opfsWrite(bytes);
  await backupWrite(bytes); // never throws; awaited so wipe/sign-out can wait for it
}

/** True when Drive's copy differs from what we last synced locally. */
function isRemoteNewer(remote: RemoteMeta, stored: RemoteMeta | null): boolean {
  if (!stored) return true;
  return stored.modifiedTime !== remote.modifiedTime || stored.size !== remote.size;
}

/** Persist a remote blob, update the sync watermark, and optionally hot-swap
 *  the in-memory DB (when the app is already running). */
async function applyRemoteBytes(bytes: Uint8Array, meta: RemoteFile, hotSwap: boolean): Promise<void> {
  // Swap before the first await so no mutation can land on the old DB.
  if (hotSwap && db) {
    db.close();
    db = openFromBytes(bytes);
    db.exec('PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON;');
    migrateSchema(db);
  }
  const seq = mutationSeq;
  // Write OPFS *before* moving the watermark: if the page dies mid-write, the
  // next launch still sees Drive as newer and pulls again, instead of taking
  // the stale OPFS copy as current and later pushing it over Drive.
  await queuePersist(bytes);
  if (meta.md5) rememberConfirmed(meta.md5);
  writeStoredMeta({ modifiedTime: meta.modifiedTime, size: meta.size });
  // Edits made on the new DB during the write still need uploading.
  if (mutationSeq === seq) {
    setPending(false);
    dirty = false;
  }
  setLastSyncAt(Date.now());
  if (hotSwap) window.dispatchEvent(new CustomEvent('gymlog:db-swapped'));
}

type DbStatus = 'idle' | 'loading' | 'ready' | 'error' | 'empty';

let sqlite3: Sqlite3Static | null = null;
let db: Database | null = null;
let status: DbStatus = 'idle';
let statusError: unknown = null;
let statusListeners: Array<(s: DbStatus) => void> = [];

// Auto-retry bookkeeping for a load that failed to reach Drive. We back off
// 2s → 4s → … capped, and stop after a handful of tries (an `online` /
// visibility event, or a manual reload, can still kick a fresh attempt).
let loadRetryTimer: ReturnType<typeof setTimeout> | null = null;
let loadRetryCount = 0;
let lastLoadOptions: { seedUrl?: string } = {};
const MAX_LOAD_RETRIES = 6;

function setStatus(s: DbStatus, err?: unknown) {
  status = s;
  statusError = err ?? null;
  if (s === 'ready') loadRetryCount = 0; // a good load clears the backoff
  for (const l of statusListeners) l(s);
}

function scheduleLoadRetry(options: { seedUrl?: string }) {
  if (loadRetryTimer || loadRetryCount >= MAX_LOAD_RETRIES) return;
  const delay = Math.min(30_000, 2_000 * 2 ** loadRetryCount);
  loadRetryCount++;
  loadRetryTimer = setTimeout(() => {
    loadRetryTimer = null;
    if (status === 'error') void loadDatabase(options).catch(() => {});
  }, delay);
}

/** Manually re-attempt a failed load (e.g. user tapped "reintentar", or the
 *  network just came back). Resets the backoff so it tries right away. */
export function retryLoad(): void {
  if (status === 'ready' || status === 'loading') return;
  loadRetryCount = 0;
  if (loadRetryTimer) { clearTimeout(loadRetryTimer); loadRetryTimer = null; }
  void loadDatabase(lastLoadOptions).catch(() => {});
}

export function getStatus(): { status: DbStatus; error: unknown } {
  return { status, error: statusError };
}

export function onStatusChange(fn: (s: DbStatus) => void): () => void {
  statusListeners.push(fn);
  fn(status);
  return () => { statusListeners = statusListeners.filter((l) => l !== fn); };
}

async function initSqlite(): Promise<Sqlite3Static> {
  if (sqlite3) return sqlite3;
  // The published typings declare no parameters, but the Emscripten module
  // accepts print hooks; without them every load logs to the console.
  const init = sqlite3InitModule as unknown as (opts: Record<string, unknown>) => Promise<Sqlite3Static>;
  sqlite3 = await init({
    print: () => {},
    printErr: (...args: any[]) => console.error('[sqlite]', ...args),
  });
  return sqlite3;
}

function openFromBytes(bytes: Uint8Array): Database {
  const s = sqlite3!;
  const db = new s.oo1.DB();
  const p = s.wasm.allocFromTypedArray(bytes);
  try {
    // RESIZEABLE: let SQLite grow the buffer when we INSERT/ALTER.
    // FREEONCLOSE: SQLite frees the buffer when the db is closed (otherwise
    // we leak WASM memory every time we swap DBs, e.g. on each import).
    const rc = s.capi.sqlite3_deserialize(
      db.pointer!,
      'main',
      p,
      bytes.byteLength,
      bytes.byteLength,
      s.capi.SQLITE_DESERIALIZE_RESIZEABLE | s.capi.SQLITE_DESERIALIZE_FREEONCLOSE,
    );
    if (rc !== 0) throw new Error(`sqlite3_deserialize failed: ${rc}`);
  } catch (e) {
    s.wasm.dealloc(p);
    throw e;
  }
  return db;
}

/** Brand-new FitNotes-compatible database with sensible default categories. */
function createEmptyDatabase(): Database {
  const s = sqlite3!;
  const db = new s.oo1.DB();
  // Match the official FitNotes SQLite schema verbatim so an export from
  // this app can be imported back into the Android FitNotes app and vice
  // versa. The DDL here is taken directly from a real FitNotes backup.
  db.exec(`
    CREATE TABLE android_metadata (locale TEXT);
    CREATE TABLE Category(_id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, colour INTEGER NOT NULL DEFAULT 0, sort_order INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE exercise(_id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, category_id INTEGER NOT NULL, exercise_type_id INTEGER NOT NULL DEFAULT 0, notes TEXT, weight_increment INTEGER, default_graph_id INTEGER, default_rest_time INTEGER, weight_unit_id INTEGER NOT NULL DEFAULT 0, is_favourite INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE training_log (_id INTEGER PRIMARY KEY AUTOINCREMENT, exercise_id INTEGER NOT NULL, date DATE NOT NULL, metric_weight INTEGER NOT NULL, reps INTEGER NOT NULL, unit INTEGER NOT NULL DEFAULT 0, routine_section_exercise_set_id INTEGER NOT NULL DEFAULT 0, timer_auto_start INTEGER NOT NULL DEFAULT 0, is_personal_record INTEGER NOT NULL DEFAULT 0, is_personal_record_first INTEGER NOT NULL DEFAULT 0, is_complete INTEGER NOT NULL DEFAULT 0, is_pending_update INTEGER NOT NULL DEFAULT 0, distance INTEGER NOT NULL DEFAULT 0, duration_seconds INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE WorkoutComment (_id INTEGER PRIMARY KEY AUTOINCREMENT, date TEXT NOT NULL, comment TEXT NOT NULL);
    CREATE TABLE BodyWeight (_id INTEGER PRIMARY KEY AUTOINCREMENT, date TEXT NOT NULL, body_weight_metric REAL NOT NULL, body_fat REAL NOT NULL DEFAULT 0, comments TEXT);
    INSERT INTO android_metadata VALUES ('en_US');
  `);
  // Default categories (FitNotes-style signed 32-bit ARGB colours).
  const cats: [string, number, number][] = [
    ['Pecho',     -11226442, 1],
    ['Tríceps',   -13330213, 2],
    ['Hombro',     -4179669, 3],
    ['Cardio',     -4342339, 4],
    ['Pierna',   -13877680, 5],
    ['Espalda',  -13710223, 6],
    ['Bíceps',    -6596170, 7],
    ['Core',     -10453621, 8],
    ['Antebrazo', -15294331, 9],
  ];
  const catId: Record<string, number> = {};
  for (const [name, colour, sort] of cats) {
    db.exec({ sql: 'INSERT INTO Category (name, colour, sort_order) VALUES (?, ?, ?)', bind: [name, colour, sort] });
    catId[name] = Number(db.selectValue('SELECT last_insert_rowid()'));
  }

  // Seed ~90 of the most common gym exercises so new users don't start from
  // an empty catalogue. All names normalised to "Nombre (implemento)".
  const seed: Array<[cat: string, name: string]> = [
    // ── Pecho ─────────────────────────────────────────────────────────
    ['Pecho', 'Press Banca Plano (barra)'],
    ['Pecho', 'Press Banca Inclinado (barra)'],
    ['Pecho', 'Press Banca Declinado (barra)'],
    ['Pecho', 'Press Banca Plano (mancuernas)'],
    ['Pecho', 'Press Banca Inclinado (mancuernas)'],
    ['Pecho', 'Press Banca Plano (multipower)'],
    ['Pecho', 'Press Pecho (máquina)'],
    ['Pecho', 'Aperturas (mancuernas)'],
    ['Pecho', 'Cruce Poleas Altas'],
    ['Pecho', 'Cruce Poleas Bajas'],
    ['Pecho', 'Contracción Pecho (máquina)'],
    ['Pecho', 'Pull Over (mancuerna)'],
    ['Pecho', 'Flexiones'],
    ['Pecho', 'Fondos en Paralelas'],
    // ── Espalda ───────────────────────────────────────────────────────
    ['Espalda', 'Dominadas'],
    ['Espalda', 'Dominadas Asistidas (máquina)'],
    ['Espalda', 'Jalón al Pecho (polea)'],
    ['Espalda', 'Jalón al Pecho Agarre Cerrado'],
    ['Espalda', 'Jalón al Pecho Agarre Supino'],
    ['Espalda', 'Remo con Barra'],
    ['Espalda', 'Remo Unilateral (mancuerna)'],
    ['Espalda', 'Remo Sentado (polea)'],
    ['Espalda', 'Remo Seal (mancuernas)'],
    ['Espalda', 'Remo en T'],
    ['Espalda', 'Remo (máquina)'],
    ['Espalda', 'Peso Muerto (barra)'],
    ['Espalda', 'Peso Muerto Rumano (barra)'],
    ['Espalda', 'Hiperextensiones'],
    ['Espalda', 'Encogimientos Trapecio (mancuernas)'],
    ['Espalda', 'Face Pull (polea)'],
    // ── Pierna ────────────────────────────────────────────────────────
    ['Pierna', 'Sentadilla (barra)'],
    ['Pierna', 'Sentadilla Frontal (barra)'],
    ['Pierna', 'Hack Squat (máquina)'],
    ['Pierna', 'Prensa (máquina)'],
    ['Pierna', 'Extensión Cuádriceps (máquina)'],
    ['Pierna', 'Femoral Tumbado (máquina)'],
    ['Pierna', 'Femoral Sentado (máquina)'],
    ['Pierna', 'Peso Muerto Rumano (mancuernas)'],
    ['Pierna', 'Zancadas (mancuernas)'],
    ['Pierna', 'Zancadas Caminando'],
    ['Pierna', 'Sentadilla Búlgara (mancuernas)'],
    ['Pierna', 'Hip Thrust (barra)'],
    ['Pierna', 'Hip Thrust (máquina)'],
    ['Pierna', 'Gemelos de Pie (máquina)'],
    ['Pierna', 'Gemelos Sentado (máquina)'],
    ['Pierna', 'Gemelos en Prensa'],
    ['Pierna', 'Abductores (máquina)'],
    ['Pierna', 'Aductores (máquina)'],
    ['Pierna', 'Patada Glúteo (máquina)'],
    // ── Hombro ────────────────────────────────────────────────────────
    ['Hombro', 'Press Militar (barra)'],
    ['Hombro', 'Press Militar (mancuernas)'],
    ['Hombro', 'Press Militar (multipower)'],
    ['Hombro', 'Press Arnold (mancuernas)'],
    ['Hombro', 'Press Hombro (máquina)'],
    ['Hombro', 'Elevación Lateral (mancuernas)'],
    ['Hombro', 'Elevación Lateral (polea)'],
    ['Hombro', 'Elevación Lateral (máquina)'],
    ['Hombro', 'Elevación Frontal (mancuernas)'],
    ['Hombro', 'Pájaros (mancuernas)'],
    ['Hombro', 'Pájaros (máquina)'],
    // ── Bíceps ────────────────────────────────────────────────────────
    ['Bíceps', 'Curl Bíceps (barra)'],
    ['Bíceps', 'Curl Bíceps (mancuernas)'],
    ['Bíceps', 'Curl Martillo (mancuernas)'],
    ['Bíceps', 'Curl Predicador (barra)'],
    ['Bíceps', 'Curl Predicador (máquina)'],
    ['Bíceps', 'Curl Bíceps (polea)'],
    ['Bíceps', 'Curl Concentrado (mancuerna)'],
    ['Bíceps', 'Curl Araña (barra)'],
    // ── Tríceps ───────────────────────────────────────────────────────
    ['Tríceps', 'Press Francés (barra)'],
    ['Tríceps', 'Press Francés (mancuernas)'],
    ['Tríceps', 'Press Banca Cerrado (barra)'],
    ['Tríceps', 'Tríceps Polea (barra recta)'],
    ['Tríceps', 'Tríceps Polea (cuerda)'],
    ['Tríceps', 'Tríceps Polea Unilateral'],
    ['Tríceps', 'Patada Tríceps (mancuerna)'],
    ['Tríceps', 'Fondos (máquina)'],
    ['Tríceps', 'Fondos en Banco'],
    // ── Core ──────────────────────────────────────────────────────────
    ['Core', 'Plancha'],
    ['Core', 'Plancha Lateral'],
    ['Core', 'Crunch'],
    ['Core', 'Crunch en Polea'],
    ['Core', 'Abdominales (máquina)'],
    ['Core', 'Elevaciones de Piernas'],
    ['Core', 'Rueda Abdominal'],
    ['Core', 'Russian Twist'],
    ['Core', 'Lumbares (máquina)'],
    // ── Antebrazo ─────────────────────────────────────────────────────
    ['Antebrazo', 'Curl Antebrazo (barra)'],
    ['Antebrazo', 'Curl Antebrazo Inverso'],
    ['Antebrazo', 'Curl Antebrazo (mancuerna)'],
    ['Antebrazo', 'Agarre Mancuernas'],
    // ── Cardio ────────────────────────────────────────────────────────
    ['Cardio', 'Cinta'],
    ['Cardio', 'Correr'],
    ['Cardio', 'Caminar'],
    ['Cardio', 'Bici'],
    ['Cardio', 'Bici Estática'],
    ['Cardio', 'Elíptica'],
    ['Cardio', 'Escalera'],
    ['Cardio', 'Remo (cardio)'],
    ['Cardio', 'Natación'],
  ];
  for (const [cat, name] of seed) {
    db.exec({
      sql: 'INSERT INTO exercise (name, category_id) VALUES (?, ?)',
      bind: [name, catId[cat]],
    });
  }
  return db;
}

function serialize(db: Database): Uint8Array {
  const s = sqlite3!;
  const bytes = s.capi.sqlite3_js_db_export(db.pointer!);
  return bytes;
}

// ── Schema migration ──────────────────────────────────────────────────
// FitNotes exports in the wild span several app versions. Older files may
// be missing columns (notably `distance` and `duration_seconds`) or even
// entire tables (`BodyWeight`, `WorkoutComment`). The app's queries assume
// a superset of the schema, so the moment the user imports/loads a stale
// file we top it up. This is safe-idempotent and runs in milliseconds.

function tableExists(db: Database, name: string): boolean {
  const n = Number(db.selectValue(
    'SELECT COUNT(*) FROM sqlite_master WHERE type = ? AND name = ?',
    ['table', name],
  ) ?? 0);
  return n > 0;
}

function columnNames(db: Database, table: string): Set<string> {
  if (!tableExists(db, table)) return new Set();
  const cols = db.exec({
    sql: `PRAGMA table_info(${table})`,
    rowMode: 'object',
    returnValue: 'resultRows',
  }) as Array<{ name: string }>;
  return new Set(cols.map((c) => c.name));
}

function addColumnIfMissing(
  db: Database,
  table: string,
  col: string,
  ddl: string,
  existing: Set<string>,
): boolean {
  if (existing.has(col)) return false;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${ddl}`);
  existing.add(col);
  return true;
}

/** Creates an index unless it already exists. Returns true if created. */
function ensureIndex(db: Database, name: string, ddl: string): boolean {
  const exists = Number(db.selectValue(
    'SELECT COUNT(*) FROM sqlite_master WHERE type = ? AND name = ?',
    ['index', name],
  ) ?? 0) > 0;
  if (exists) return false;
  db.exec(ddl);
  return true;
}

/** Brings an arbitrary FitNotes export up to the schema the app's queries
 *  expect. Idempotent. Returns true if it actually changed anything, so the
 *  caller can persist the upgraded bytes once. */
function migrateSchema(db: Database): boolean {
  let changed = false;
  const add = (table: string, col: string, ddl: string, cols: Set<string>) => {
    if (addColumnIfMissing(db, table, col, ddl, cols)) changed = true;
  };
  // ---- training_log: cardio fields + flags ------------------------------
  if (tableExists(db, 'training_log')) {
    const cols = columnNames(db, 'training_log');
    add('training_log', 'unit',                            'INTEGER NOT NULL DEFAULT 0', cols);
    add('training_log', 'routine_section_exercise_set_id', 'INTEGER NOT NULL DEFAULT 0', cols);
    add('training_log', 'timer_auto_start',                'INTEGER NOT NULL DEFAULT 0', cols);
    add('training_log', 'is_personal_record',              'INTEGER NOT NULL DEFAULT 0', cols);
    add('training_log', 'is_personal_record_first',        'INTEGER NOT NULL DEFAULT 0', cols);
    add('training_log', 'is_complete',                     'INTEGER NOT NULL DEFAULT 0', cols);
    add('training_log', 'is_pending_update',               'INTEGER NOT NULL DEFAULT 0', cols);
    add('training_log', 'distance',                        'REAL NOT NULL DEFAULT 0',    cols);
    add('training_log', 'duration_seconds',                'INTEGER NOT NULL DEFAULT 0', cols);
  }

  // ---- exercise: extended metadata -------------------------------------
  if (tableExists(db, 'exercise')) {
    const cols = columnNames(db, 'exercise');
    add('exercise', 'exercise_type_id',  'INTEGER NOT NULL DEFAULT 0', cols);
    add('exercise', 'notes',             'TEXT',                       cols);
    add('exercise', 'weight_increment',  'INTEGER',                    cols);
    add('exercise', 'default_graph_id',  'INTEGER',                    cols);
    add('exercise', 'default_rest_time', 'INTEGER',                    cols);
    add('exercise', 'weight_unit_id',    'INTEGER NOT NULL DEFAULT 0', cols);
    add('exercise', 'is_favourite',      'INTEGER NOT NULL DEFAULT 0', cols);
  }

  // ---- Category: colour + sort_order -----------------------------------
  if (tableExists(db, 'Category')) {
    const cols = columnNames(db, 'Category');
    add('Category', 'colour',     'INTEGER NOT NULL DEFAULT 0', cols);
    add('Category', 'sort_order', 'INTEGER NOT NULL DEFAULT 0', cols);
  }

  // ---- Indexes (app-owned, harmless to the FitNotes Android app) -------
  // The PR badges run correlated subqueries per set over the whole
  // training_log filtered by exercise_id (+ date), and every calendar /
  // diary / stats view groups or filters by date. Without indexes each of
  // those is a full table scan — noticeable in WASM once the log passes a
  // few thousand sets (the year heatmap alone runs hundreds of them).
  // Prefixed `gymlog_` so they never collide with FitNotes' own schema.
  changed = ensureIndex(db, 'gymlog_idx_tl_exercise_date',
    'CREATE INDEX gymlog_idx_tl_exercise_date ON training_log(exercise_id, date)') || changed;
  changed = ensureIndex(db, 'gymlog_idx_tl_date',
    'CREATE INDEX gymlog_idx_tl_date ON training_log(date)') || changed;

  // ---- Optional satellite tables ---------------------------------------
  if (!tableExists(db, 'WorkoutComment')) {
    db.exec(`CREATE TABLE WorkoutComment (
      _id INTEGER PRIMARY KEY AUTOINCREMENT,
      date TEXT NOT NULL,
      comment TEXT NOT NULL
    )`);
    changed = true;
  }
  if (!tableExists(db, 'BodyWeight')) {
    db.exec(`CREATE TABLE BodyWeight (
      _id INTEGER PRIMARY KEY AUTOINCREMENT,
      date TEXT NOT NULL,
      body_weight_metric REAL NOT NULL,
      body_fat REAL NOT NULL DEFAULT 0,
      comments TEXT
    )`);
    changed = true;
  } else {
    const cols = columnNames(db, 'BodyWeight');
    add('BodyWeight', 'body_fat', 'REAL NOT NULL DEFAULT 0', cols);
    add('BodyWeight', 'comments', 'TEXT',                    cols);
  }
  // Index after the table is guaranteed to exist.
  changed = ensureIndex(db, 'gymlog_idx_wc_date',
    'CREATE INDEX gymlog_idx_wc_date ON WorkoutComment(date)') || changed;
  return changed;
}

// ── OPFS persistence ───────────────────────────────────────────────────
async function opfsRead(): Promise<Uint8Array | null> {
  if (!('storage' in navigator) || !navigator.storage.getDirectory) return null;
  try {
    const root = await navigator.storage.getDirectory();
    const handle = await root.getFileHandle(OPFS_NAME.replace(/^\//, ''), { create: false });
    const file = await handle.getFile();
    return new Uint8Array(await file.arrayBuffer());
  } catch {
    return null;
  }
}

async function opfsWrite(bytes: Uint8Array): Promise<void> {
  if (!('storage' in navigator) || !navigator.storage.getDirectory) return;
  const root = await navigator.storage.getDirectory();
  const handle = await root.getFileHandle(OPFS_NAME.replace(/^\//, ''), { create: true });
  const w = await (handle as any).createWritable();
  await w.write(bytes);
  await w.close();
}

async function opfsDelete(): Promise<void> {
  if (!('storage' in navigator) || !navigator.storage.getDirectory) return;
  const root = await navigator.storage.getDirectory();
  try { await root.removeEntry(OPFS_NAME.replace(/^\//, '')); } catch {}
}

// ── lifecycle ──────────────────────────────────────────────────────────

/** Ask the browser for "persistent" storage. On iOS Safari and Chrome
 *  this prevents OPFS / localStorage from being cleared automatically
 *  after a few days of inactivity, which is the most common cause of
 *  "I logged a set yesterday and now it's gone". Best-effort — browsers
 *  may grant or deny without prompting. */
async function requestPersistentStorage(): Promise<void> {
  try {
    if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
      const already = await navigator.storage.persisted?.();
      if (!already) await navigator.storage.persist();
    }
  } catch {
    // ignore — purely a nice-to-have
  }
}

export async function loadDatabase(options: { seedUrl?: string } = {}): Promise<void> {
  if (status === 'loading' || status === 'ready') return;
  syncHalted = false;
  lastLoadOptions = options;
  setStatus('loading');
  try {
    await initSqlite();
    void requestPersistentStorage();

    // 1. Prefer OPFS; fall back to IndexedDB mirror if OPFS is empty.
    let bytes = await opfsRead();
    if (!bytes) {
      const mirrored = await backupRead();
      if (mirrored) {
        bytes = mirrored;
        await persistLocalBytes(bytes);
        console.log('[load] restored OPFS from IndexedDB backup');
      }
    }

    // 2. No local copy (new device, or storage was wiped): Drive is the only
    //    source, so this is the one case where opening waits on the network.
    //    When a local copy exists the app opens from it immediately and the
    //    reconcile with Drive runs in the background (see the end of this
    //    function), so a weak signal never blocks the screen.
    //
    //    We track whether the Drive read actually SUCCEEDED (vs. threw on a
    //    flaky network / expired token). Fabricating + pushing an empty DB
    //    below is only safe when we are certain Drive has nothing to lose.
    let remoteReadFailed = false;
    let remoteFileExists = false;
    if (!bytes && hasAccount()) {
      await ensureDriveAccess(false).catch(() => {});
      let meta: RemoteFile | null = null;
      try {
        meta = await getRemoteMeta();
      } catch (e) {
        remoteReadFailed = true;
        console.error('[load] getRemoteMeta failed', e);
      }
      if (meta) {
        remoteFileExists = true;
        try {
          const remote = await pullBlobFromDrive(meta);
          if (remote) {
            bytes = new Uint8Array(remote);
            await applyRemoteBytes(bytes, meta, false);
            console.log('[sync] pulled remote copy on load');
          }
        } catch (e) {
          console.error('[load] pullBlobFromDrive failed', e);
        }
        if (!bytes) remoteReadFailed = true;
      }
    }

    // 3. Dev fallback — load the bundled seed file.
    if (!bytes && options.seedUrl) {
      const res = await fetch(options.seedUrl).catch(() => null);
      if (res?.ok) {
        bytes = new Uint8Array(await res.arrayBuffer());
        await persistLocalBytes(bytes);
      }
    }

    if (!bytes) {
      // We have no local copy. Creating a fresh empty DB and pushing it is
      // only safe when we are CERTAIN there's nothing on Drive to overwrite.
      // If we're signed in but the Drive read failed — OR it told us a file
      // exists that we just couldn't download — pushing an empty DB now would
      // clobber the real backup (this is exactly the "opened on the laptop,
      // network hiccuped, lost everything" trap). Bail to a recoverable error
      // and let the retry below pull once Drive is reachable again.
      if (hasAccount() && (remoteReadFailed || remoteFileExists)) {
        console.warn('[load] no local copy and Drive unreadable — refusing to seed/clobber, will retry');
        setStatus('error', new Error('No se pudo cargar tu copia de Google Drive. Reintentando…'));
        scheduleLoadRetry(options);
        return;
      }

      // Anonymous visitor with nothing stored locally: don't fabricate a
      // local-only DB they could scribble into (it would never sync). Mark
      // 'empty' so useDatabase() bounces them to /login. Returning users keep
      // working because their OPFS copy is found above before we get here.
      if (!hasAccount()) {
        setStatus('empty');
        return;
      }

      // Signed in with Drive confirmed empty → genuinely new user. Start fresh
      // with an empty schema and push it so future devices find the same file.
      db = createEmptyDatabase();
      db.exec('PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON;');
      migrateSchema(db); // fresh schema is current — this just adds the indexes
      setStatus('ready');
      scheduleSync(true).catch(() => {});
      return;
    }

    db = openFromBytes(bytes);
    db.exec('PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON;');
    const migrated = migrateSchema(db);
    setStatus('ready');
    // If the file was an older FitNotes schema we just upgraded, persist the
    // migrated bytes once — otherwise we'd re-run the migration on every load
    // and Drive/other devices would never get the newer shape.
    if (migrated) {
      try { await persistLocalBytes(serialize(db)); } catch (e) { console.error('[load] persist migrated bytes', e); }
    }
    // Background reconcile: pull another device's changes, or push edits
    // left pending by a previous session. A schema migration alone is not an
    // edit: every device migrates on load, so it isn't marked as pending (it
    // would otherwise be parked as a bogus conflict when Drive moved on).
    if (hasAccount()) void requestSync();
  } catch (e) {
    console.error('loadDatabase', e);
    setStatus('error', e);
  }
}

/** Replace the in-memory DB with these bytes (user uploaded a backup).
 *  Runs `migrateSchema` so older FitNotes exports (missing cardio columns,
 *  satellite tables, etc.) are brought up to the shape our queries
 *  expect — and the migrated bytes are what we persist to OPFS/Drive. */
export async function importBytes(bytes: Uint8Array): Promise<void> {
  await initSqlite();

  // Fail fast with a readable message when the bytes are not a SQLite file
  // at all. The sqlite3 magic string is the first 16 bytes.
  const MAGIC = 'SQLite format 3\0';
  const head = new TextDecoder().decode(bytes.slice(0, 16));
  if (head !== MAGIC) {
    throw new Error(
      'El archivo no parece un backup de FitNotes: no es una base de datos SQLite.',
    );
  }

  let newDb: Database;
  try {
    newDb = openFromBytes(bytes);
  } catch (e: any) {
    console.error('[import] sqlite3_deserialize failed', e);
    throw new Error(
      'No se pudo abrir el archivo: ' + (e?.message ?? 'error desconocido al deserializar'),
    );
  }

  // Quick shape check — the three tables the app needs. If none exist,
  // this isn't a FitNotes DB at all (could be somebody else's SQLite file).
  try {
    const core = Number(newDb.selectValue(
      `SELECT COUNT(*) FROM sqlite_master
       WHERE type = 'table' AND name IN ('Category','exercise','training_log')`,
    ) ?? 0);
    if (core < 3) {
      newDb.close();
      throw new Error(
        'El archivo no parece un backup de FitNotes: faltan las tablas Category/exercise/training_log.',
      );
    }
  } catch (e: any) {
    console.error('[import] shape check failed', e);
    throw e instanceof Error ? e : new Error(String(e));
  }

  try {
    newDb.exec('PRAGMA foreign_keys=OFF;'); // don't block ALTERs on existing FK rows
    migrateSchema(newDb);
    newDb.exec('PRAGMA foreign_keys=ON;');
  } catch (e: any) {
    console.error('[import] migrateSchema failed', e);
    newDb.close();
    throw new Error(
      'Error SQL migrando el esquema: ' + (e?.message ?? 'sin detalle'),
    );
  }

  // Only swap once migration succeeded — if something above throws we keep
  // the previous DB intact.
  if (db) { db.close(); db = null; }
  db = newDb;
  // Mark the import as unsynced in the same tick as the swap, so a sync round
  // already downloading can't treat it as clean and replace it with Drive's.
  syncHalted = false;
  dirty = true;
  mutationSeq++;
  setPending(true);
  setForcePush(true);
  forceSince = mutationSeq;

  // Persist the migrated bytes, not the originals, so future loads don't
  // have to re-migrate.
  try {
    // Through the queue, so a write of the previous DB still in flight can't
    // land after this one and leave OPFS holding the pre-import data.
    await queuePersist(serialize(db));
  } catch (e: any) {
    console.error('[import] persist failed', e);
    // Don't bail — the in-memory DB is already usable.
  }
  setStatus('ready');

  // The import was marked pending + force-push at the swap above: it must
  // replace Drive's copy (sync model, point 6), even if the page navigates
  // away before the upload lands (LoginView does an immediate
  // window.location.replace) and the push only happens on the next load.
  // We also await the push so the data usually reaches Drive first.
  try {
    await scheduleSync(true);
  } catch (e) {
    console.error('[import] initial sync failed; will self-heal on next load', e);
    // pending stays set → load-time self-heal re-pushes the OPFS bytes.
  }
}

export function getDb(): Database {
  if (!db) throw new Error('Database not loaded — call loadDatabase() first.');
  return db;
}

// ── sync to Drive ─────────────────────────────────────────────────────
//
// Reliability model (built for a gym with one bar of signal):
//   1. Every mutation is written to OPFS within a moment, independent of the
//      network, and the "unpushed changes" bit is persisted to localStorage
//      so a session that dies mid-push self-heals on the next launch.
//   2. All Drive work goes through one serialized loop (`requestSync`):
//      look at the remote copy, pull it if another device changed it,
//      otherwise push ours. Bursts of edits coalesce into a single upload.
//   3. A network failure is not an error: the state becomes `offline` and a
//      backoff timer retries (as do `online`, visibility and a 2-min poll).
//   4. The MD5 of every upload is remembered. When an upload landed but its
//      response was lost to a dropped connection, Drive's copy is then
//      recognised as ours instead of being "pulled" over newer local edits.
//   5. If another device really did push while this one had unsynced edits,
//      Drive's copy wins (it's what every other device sees) and the local
//      bytes are parked as a conflict copy that Settings can restore.
//   6. An explicit import or restore is the user saying "this is my data":
//      the next push replaces Drive's copy whatever it holds.

export type SyncState = 'idle' | 'dirty' | 'syncing' | 'offline' | 'error';
const LS_LAST_SYNC = 'gymlog-last-sync';
const LS_PENDING = 'gymlog-sync-pending';
const LS_ATTEMPTED_MD5 = 'gymlog-pushed-md5';
const LS_CONFIRMED_MD5 = 'gymlog-confirmed-md5';
const LS_FORCE_PUSH = 'gymlog-force-push';
const PUSH_DEBOUNCE_MS = 1_500;
const PERSIST_DEBOUNCE_MS = 250;
const MAX_RETRY_DELAY_MS = 60_000;

let dirty = false;
let mutationSeq = 0;
let syncLoop: Promise<void> | null = null;
let rerunSync = false;
let pushTimer: ReturnType<typeof setTimeout> | null = null;
let persistTimer: ReturnType<typeof setTimeout> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retryCount = 0;
let persistChain: Promise<void> = Promise.resolve();
// Set by wipe/sign-out so no sync round can run (or re-upload) meanwhile.
let syncHalted = false;
// mutationSeq when the pending import/restore was made: only a push of bytes
// serialized at or after it fulfils the "replace Drive" request.
let forceSince = 0;
let syncState: SyncState = 'idle';
let lastSyncAt: number | null = (() => {
  try {
    const raw = localStorage.getItem(LS_LAST_SYNC);
    return raw ? Number(raw) : null;
  } catch { return null; }
})();
const syncListeners = new Set<(info: { state: SyncState; lastSyncAt: number | null }) => void>();

function setSyncState(next: SyncState) {
  syncState = next;
  for (const l of syncListeners) l({ state: syncState, lastSyncAt });
}
function setLastSyncAt(ts: number | null) {
  lastSyncAt = ts;
  try {
    if (ts) localStorage.setItem(LS_LAST_SYNC, String(ts));
    else localStorage.removeItem(LS_LAST_SYNC);
  } catch {}
  for (const l of syncListeners) l({ state: syncState, lastSyncAt });
}

function isPending(): boolean {
  try { return localStorage.getItem(LS_PENDING) === '1'; } catch { return false; }
}
function setPending(v: boolean): void {
  try {
    if (v) localStorage.setItem(LS_PENDING, '1');
    else localStorage.removeItem(LS_PENDING);
  } catch {}
}
function wantsPush(): boolean {
  return dirty || isPending();
}
function isOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

// MD5 bookkeeping, newest last:
//   • attempted: uploads started since the last confirmed sync. A remote file
//     with one of these hashes is our own upload, even if its response never
//     arrived. Cleared whenever we're known to be in sync with Drive, so an
//     old version restored elsewhere is never mistaken for ours.
//   • confirmed: versions known to be on Drive (upload acknowledged, seen on
//     Drive, or downloaded). A local DB with one of these hashes has nothing
//     unsynced. An attempt alone doesn't count: it may never have landed.
function readHashes(key: string): string[] {
  try { return JSON.parse(localStorage.getItem(key) ?? '[]'); } catch { return []; }
}
function addHash(key: string, md5: string): void {
  try {
    const list = readHashes(key).filter((h) => h !== md5);
    list.push(md5);
    localStorage.setItem(key, JSON.stringify(list.slice(-20)));
  } catch {}
}
function rememberAttempt(md5: string): void { addHash(LS_ATTEMPTED_MD5, md5); }
function rememberConfirmed(md5: string): void {
  addHash(LS_CONFIRMED_MD5, md5);
  try { localStorage.removeItem(LS_ATTEMPTED_MD5); } catch {}
}
function isOwnUpload(md5: string | null): boolean {
  return !!md5 && readHashes(LS_ATTEMPTED_MD5).includes(md5);
}
function isOnDrive(md5: string): boolean {
  return readHashes(LS_CONFIRMED_MD5).includes(md5);
}

function isForcePush(): boolean {
  try { return localStorage.getItem(LS_FORCE_PUSH) === '1'; } catch { return false; }
}
function setForcePush(v: boolean): void {
  try {
    if (v) localStorage.setItem(LS_FORCE_PUSH, '1');
    else localStorage.removeItem(LS_FORCE_PUSH);
  } catch {}
}

/** Serialize OPFS writes: overlapping `createWritable()` calls on the same
 *  file can fail, and the last write must be the newest bytes. */
function queuePersist(bytes: Uint8Array): Promise<void> {
  const p = persistChain.then(() => persistLocalBytes(bytes));
  persistChain = p.catch((e) => console.error('[persist]', e));
  return p;
}

function persistNow(): Promise<void> {
  if (persistTimer) { clearTimeout(persistTimer); persistTimer = null; }
  if (!db) return persistChain;
  return queuePersist(serialize(db)).catch(() => {});
}

export function getSyncInfo(): { state: SyncState; lastSyncAt: number | null } {
  return { state: syncState, lastSyncAt };
}

export function onSyncChange(fn: (info: { state: SyncState; lastSyncAt: number | null }) => void): () => void {
  syncListeners.add(fn);
  fn({ state: syncState, lastSyncAt });
  return () => { syncListeners.delete(fn); };
}

export function markDirty() {
  dirty = true;
  mutationSeq++;
  setPending(true);
  if (syncState !== 'syncing') setSyncState(isOffline() ? 'offline' : 'dirty');
  if (!persistTimer) {
    persistTimer = setTimeout(() => { void persistNow(); }, PERSIST_DEBOUNCE_MS);
  }
  schedulePush(PUSH_DEBOUNCE_MS);
}

function schedulePush(delay: number) {
  if (!hasAccount()) return;
  if (pushTimer) clearTimeout(pushTimer);
  pushTimer = setTimeout(() => { pushTimer = null; void requestSync(); }, delay);
}

function scheduleRetry() {
  if (retryTimer || !wantsPush()) return;
  const delay = Math.min(MAX_RETRY_DELAY_MS, 5_000 * 2 ** retryCount);
  retryCount++;
  retryTimer = setTimeout(() => { retryTimer = null; void requestSync(); }, delay);
}

function clearRetry() {
  if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
  retryCount = 0;
}

/** Run a sync round, or join the one in progress (which then runs again). */
function requestSync(): Promise<void> {
  if (pushTimer) { clearTimeout(pushTimer); pushTimer = null; }
  if (syncHalted) return Promise.resolve();
  if (syncLoop) { rerunSync = true; return syncLoop; }
  syncLoop = (async () => {
    try {
      do {
        rerunSync = false;
        // A failed round leaves the retry timer in charge; don't spin.
        if (!(await syncOnce())) break;
      } while (rerunSync);
    } finally {
      syncLoop = null;
    }
  })();
  return syncLoop;
}

/** One reconcile with Drive. Resolves false when it couldn't finish. */
async function syncOnce(): Promise<boolean> {
  if (syncHalted || !db || !hasAccount()) return true;
  if (isOffline()) {
    if (wantsPush()) { setSyncState('offline'); scheduleRetry(); }
    return false;
  }

  let pushSeq: number | null = null;
  try {
    if (wantsPush()) setSyncState('syncing');
    if (!(await ensureDriveAccess(false))) {
      // No silent token: either no signal, or Google needs an interactive
      // re-auth (the header pill offers "renovar acceso" for that case).
      if (wantsPush()) { setSyncState('offline'); scheduleRetry(); }
      else setSyncState('idle');
      return false;
    }

    const remote = await getRemoteMeta();
    if (syncHalted || !db) return true;
    if (remote && !isForcePush() && isRemoteNewer(remote, readStoredMeta())) {
      if (isOwnUpload(remote.md5)) {
        // An earlier upload of ours landed but we never saw the response.
        rememberConfirmed(remote.md5!);
        writeStoredMeta({ modifiedTime: remote.modifiedTime, size: remote.size });
      } else {
        const buf = await pullBlobFromDrive(remote);
        if (syncHalted || !db) return true;
        if (!buf) throw new Error('drive download returned nothing');
        // An import/restore landed while we were downloading: it replaces
        // Drive's copy, so drop this download and go push it instead.
        if (isForcePush()) { rerunSync = true; return true; }
        if (!(await parkLocalEditsIfAny())) {
          // Edits kept landing while we saved them; try again shortly.
          scheduleRetry();
          return false;
        }
        // parkLocalEditsIfAny resolved with no await left before the swap
        // at the top of applyRemoteBytes, so no edit can slip in and be lost.
        await applyRemoteBytes(new Uint8Array(buf), remote, true);
        clearRetry();
        setSyncState('idle');
        return true;
      }
    }

    if (!wantsPush()) {
      clearRetry();
      setSyncState('idle');
      return true;
    }

    setSyncState('syncing');
    pushSeq = mutationSeq;
    dirty = false;
    const bytes = serialize(db);
    const md5 = md5Hex(bytes);
    if (remote && remote.md5 === md5) {
      // Drive already holds exactly these bytes (e.g. the lost-response case).
      rememberConfirmed(md5);
      writeStoredMeta({ modifiedTime: remote.modifiedTime, size: remote.size });
    } else {
      if (syncHalted) return true;
      rememberAttempt(md5);
      const meta = await pushBlobToDrive(bytes);
      if (meta.size !== bytes.byteLength) {
        throw new Error('La subida a Drive no se verificó correctamente');
      }
      rememberConfirmed(md5);
      writeStoredMeta({ modifiedTime: meta.modifiedTime, size: meta.size });
    }
    setLastSyncAt(Date.now());
    if (pushSeq >= forceSince) setForcePush(false);
    // Only clear the pending bit if no new mutation came in mid-flight.
    if (mutationSeq === pushSeq) setPending(false);
    clearRetry();
    if (dirty) rerunSync = true;
    setSyncState(dirty ? 'dirty' : 'idle');
    return true;
  } catch (e) {
    if (pushSeq !== null) dirty = true; // keep the edits queued for the retry
    const network = isNetworkError(e);
    if (network) console.warn('[sync] network unavailable, will retry', e);
    else console.error('[sync] failed', e);
    if (wantsPush()) {
      setSyncState(network ? 'offline' : 'error');
      scheduleRetry();
    } else {
      setSyncState(network ? 'idle' : 'error');
    }
    return false;
  }
}

/** Before Drive's copy replaces the local DB, keep any unsynced local edits
 *  as a conflict copy. Resolves true when the current local state is safe
 *  (parked, or nothing to park) and false if edits kept landing meanwhile.
 *  Throws if the copy can't be stored, so the caller never swaps. */
async function parkLocalEditsIfAny(): Promise<boolean> {
  let parkedId: string | null = null;
  for (let i = 0; i < 5; i++) {
    if (!db || !wantsPush()) return true;
    const seq = mutationSeq;
    const local = serialize(db);
    // Same bytes as a version already on Drive: nothing unsynced to keep.
    if (isOnDrive(md5Hex(local))) return true;
    const id = await conflictWrite(local);
    if (parkedId) await conflictDelete(parkedId); // superseded by the newer copy
    parkedId = id;
    if (mutationSeq === seq) {
      console.warn('[sync] another device updated Drive; local edits saved as a conflict copy');
      window.dispatchEvent(new CustomEvent('gymlog:sync-conflict'));
      return true;
    }
  }
  // Not swapping this round: drop the partial copy, the retry parks afresh.
  if (parkedId) await conflictDelete(parkedId);
  return false;
}

export async function checkForRemoteUpdates(): Promise<void> {
  return requestSync();
}

export async function scheduleSync(immediate = false): Promise<void> {
  if (!immediate) { markDirty(); return; }
  dirty = true;
  setPending(true);
  return requestSync();
}

/** Serialize the current in-memory database. Callers typically trigger a
 *  download of the bytes as a .fitnotes file. */
export function exportBytes(): Uint8Array {
  if (!db) throw new Error('Database not loaded.');
  return serialize(db);
}

/** Force a flush right now. Resolves when the sync round completes. */
export async function flushNow(): Promise<void> {
  if (!wantsPush()) return;
  dirty = true;
  return requestSync();
}

/** User-triggered "sincroniza ya": reconciles both ways right away. If the
 *  silent token refresh has been failing (iOS Safari, blocked third-party
 *  cookies), this is also our chance to prompt from inside the gesture. */
export async function forceSync(): Promise<void> {
  if (!hasAccount()) return;
  clearRetry();
  // No signal: a token popup can't work, just try (and keep retrying).
  if (isOffline()) return requestSync();
  if (!hasValidToken()) {
    const renewed = await renewAccess(true);
    if (!renewed) return;
  }
  await requestSync();
  // Drive rejected the token (a 401 drops it): re-auth inside this tap.
  if (syncState === 'error' && !hasValidToken() && (await renewAccess(true))) {
    await requestSync();
  }
}

// ── conflict copies (see sync model, point 5) ─────────────────────────

export async function getConflictCopies(): Promise<ConflictCopy[]> {
  return conflictList();
}

export async function getConflictCount(): Promise<number> {
  return conflictCount();
}

export async function discardConflictCopy(id: string): Promise<void> {
  await conflictDelete(id);
  window.dispatchEvent(new CustomEvent('gymlog:sync-conflict'));
}

/** Make a parked copy the current DB again and upload it over Drive's. */
export async function restoreConflictCopy(id: string): Promise<void> {
  const copy = (await conflictList()).find((c) => c.id === id);
  if (!copy) return;
  await importBytes(copy.bytes);
  await discardConflictCopy(id);
}

/** Add what a parked copy has and the current DB lacks (see merge.ts), then
 *  drop the copy. The merged result syncs like any other edit. */
export async function mergeConflictCopy(id: string): Promise<MergeResult | null> {
  const copy = (await conflictList()).find((c) => c.id === id);
  if (!copy) return null;
  // Settings doesn't open the database on its own.
  if (!db) await loadDatabase(lastLoadOptions);
  if (!db) throw new Error('No se pudo abrir la base de datos para fusionar la copia.');
  const source = openFromBytes(copy.bytes);
  let result: MergeResult;
  try {
    migrateSchema(source); // the copy may predate a schema top-up
    result = mergeDatabases(db, source);
  } finally {
    source.close();
  }
  if (mergedAnything(result)) {
    markDirty();
    await persistNow(); // on disk before the copy that held these edits goes
    window.dispatchEvent(new CustomEvent('gymlog:db-swapped'));
  }
  await discardConflictCopy(id);
  return result;
}

/** Test seam: a fresh in-memory database with the default catalogue, no
 *  OPFS/Drive involved. Returns the sqlite3 API for building fixtures. */
export async function initMemoryDatabaseForTests(): Promise<Sqlite3Static> {
  const s = await initSqlite();
  if (db) db.close();
  db = createEmptyDatabase();
  migrateSchema(db);
  return s;
}

if (typeof window !== 'undefined') {
  const reconcileSync = () => {
    if (syncLoop || !hasAccount()) return;
    void requestSync();
  };

  // Page is being torn down: write OPFS now and try a last push. The push may
  // not complete on mobile, but the pending flag survives in localStorage so
  // the next session self-heals.
  window.addEventListener('pagehide', () => {
    void persistNow();
    if (wantsPush()) void requestSync();
  });

  window.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      void persistNow();
      if (wantsPush()) void requestSync();
    } else if (document.visibilityState === 'visible') {
      // Came back from background. If a previous load bailed because Drive
      // was unreachable, retry now. Otherwise finish any pending upload and
      // check whether another device pushed an update.
      if (status === 'error') { retryLoad(); return; }
      reconcileSync();
    }
  });

  // Network came back: retry a stalled load first, else reconcile right away.
  window.addEventListener('online', () => {
    if (status === 'error') { retryLoad(); return; }
    clearRetry();
    reconcileSync();
  });

  window.addEventListener('offline', () => {
    if (wantsPush() && syncState !== 'syncing') setSyncState('offline');
  });

  // Background poll: every 2 minutes while foreground, reconcile with Drive.
  setInterval(() => {
    if (document.visibilityState !== 'visible') return;
    reconcileSync();
  }, 120_000);
}

/** Stop all sync activity and wait for a round already in flight, so it
 *  can't re-upload data that is about to be deleted. */
async function haltSync(): Promise<void> {
  syncHalted = true;
  if (pushTimer) { clearTimeout(pushTimer); pushTimer = null; }
  if (persistTimer) { clearTimeout(persistTimer); persistTimer = null; }
  clearRetry();
  if (syncLoop) await syncLoop.catch(() => {});
  await persistChain; // let queued OPFS/mirror writes land before deleting
}

function clearSyncMarkers() {
  try {
    localStorage.removeItem(LS_ATTEMPTED_MD5);
    localStorage.removeItem(LS_CONFIRMED_MD5);
  } catch {}
  setForcePush(false);
}

/** Destructive — remove the gymlog.fitnotes backup from the user's Drive
 *  AND the local OPFS copy, then close the in-memory DB. The caller is
 *  expected to reload the page so a fresh empty DB is seeded. */
export async function wipeAll(): Promise<void> {
  await haltSync();
  try {
    await deleteBlobFromDrive();
  } catch (e) {
    console.error('[wipe] drive', e);
    syncHalted = false; // nothing was wiped; keep syncing
    void requestSync();
    throw e;
  }
  await clearLocalData();
}

// ── teardown on sign-out ──────────────────────────────────────────────
export async function resetLocal(): Promise<void> {
  await haltSync();
  await clearLocalData();
}

async function clearLocalData(): Promise<void> {
  if (db) { db.close(); db = null; }
  await opfsDelete();
  await backupDelete();
  // Parked copies belong to this account's data too: never leave them for
  // whoever signs in next.
  await conflictDeleteAll();
  writeStoredMeta(null);
  try { localStorage.removeItem(LS_LOCAL_HASH); } catch {}
  setLastSyncAt(null);
  setPending(false);
  dirty = false;
  clearSyncMarkers();
  setSyncState('idle');
  setStatus('idle');
}
