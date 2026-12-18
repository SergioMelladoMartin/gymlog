// Fold a set-aside conflict copy back into the current database.
//
// A conflict copy is a whole FitNotes file holding edits this device never
// managed to upload. "Use this copy" throws away what the other device did;
// "discard" throws away what this one did. Merging keeps both: everything the
// copy has that the current database lacks is added, nothing is removed.
//
// Rows are matched by content, never by `_id` — both files grew from the same
// ancestor, so the same id usually means two different sets.
//
// Known limits, stated in the confirmation dialog: a set deleted on the other
// device comes back if the copy still has it, and a set edited on one side
// ends up present in both versions.

import type { Database } from '@sqlite.org/sqlite-wasm';
import { foldText } from './text';

export interface MergeResult {
  sets: number;
  exercises: number;
  categories: number;
  comments: number;
  bodyWeights: number;
}

function all<T>(db: Database, sql: string, bind: unknown[] = []): T[] {
  return db.exec({ sql, bind: bind as any, rowMode: 'object', returnValue: 'resultRows' }) as T[];
}

function lastId(db: Database): number {
  return Number(db.selectValue('SELECT last_insert_rowid()'));
}

const exerciseKey = (categoryName: string, name: string) => `${foldText(categoryName)}\u0000${foldText(name)}`;

/** Adds to `target` whatever `source` has and `target` lacks. Both must
 *  already be on the current schema. Atomic: on any error nothing is added. */
export function mergeDatabases(target: Database, source: Database): MergeResult {
  const result: MergeResult = { sets: 0, exercises: 0, categories: 0, comments: 0, bodyWeights: 0 };

  target.exec('BEGIN');
  try {
    // ── categories, by folded name ──────────────────────────────────────
    const categoryId = new Map<string, number>();
    for (const c of all<{ _id: number; name: string }>(target, 'SELECT _id, name FROM Category')) {
      categoryId.set(foldText(c.name), c._id);
    }
    let nextSort = Number(target.selectValue('SELECT COALESCE(MAX(sort_order), 0) FROM Category'));
    const sourceCategories = all<{ _id: number; name: string; colour: number }>(
      source, 'SELECT _id, name, colour FROM Category ORDER BY sort_order, _id',
    );
    const sourceCategoryName = new Map<number, string>();
    for (const c of sourceCategories) {
      sourceCategoryName.set(c._id, c.name);
      if (categoryId.has(foldText(c.name))) continue;
      target.exec({
        sql: 'INSERT INTO Category (name, colour, sort_order) VALUES (?, ?, ?)',
        bind: [c.name, c.colour ?? 0, ++nextSort],
      });
      categoryId.set(foldText(c.name), lastId(target));
      result.categories++;
    }

    // ── exercises, by category + name ───────────────────────────────────
    const exerciseId = new Map<string, number>();
    for (const e of all<{ _id: number; name: string; category: string }>(
      target, 'SELECT e._id, e.name, c.name AS category FROM exercise e JOIN Category c ON c._id = e.category_id',
    )) {
      exerciseId.set(exerciseKey(e.category, e.name), e._id);
    }
    // source exercise _id → target exercise _id
    const mapped = new Map<number, number>();
    for (const e of all<any>(source, 'SELECT * FROM exercise ORDER BY _id')) {
      const category = sourceCategoryName.get(e.category_id);
      if (category == null) continue; // orphan row: no category to file it under
      const key = exerciseKey(category, e.name);
      let id = exerciseId.get(key);
      if (id == null) {
        target.exec({
          sql: `INSERT INTO exercise (name, category_id, exercise_type_id, notes, weight_increment,
                                      default_graph_id, default_rest_time, weight_unit_id, is_favourite)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          bind: [
            e.name, categoryId.get(foldText(category))!, e.exercise_type_id ?? 0, e.notes ?? null,
            e.weight_increment ?? null, e.default_graph_id ?? null, e.default_rest_time ?? null,
            e.weight_unit_id ?? 0, e.is_favourite ?? 0,
          ],
        });
        id = lastId(target);
        exerciseId.set(key, id);
        result.exercises++;
      }
      mapped.set(e._id, id);
    }

    // ── sets ────────────────────────────────────────────────────────────
    // Identical sets are legitimate (3 × 80 kg × 8), so compare how many of
    // each the two sides hold and add only the difference.
    const setKey = (ex: number, r: any) =>
      `${ex}|${r.date}|${Number(r.metric_weight)}|${Number(r.reps)}|${Number(r.distance)}|${Number(r.duration_seconds)}`;
    const have = new Map<string, number>();
    for (const r of all<any>(
      target, 'SELECT exercise_id, date, metric_weight, reps, distance, duration_seconds FROM training_log',
    )) {
      const k = setKey(r.exercise_id, r);
      have.set(k, (have.get(k) ?? 0) + 1);
    }
    for (const r of all<any>(source, 'SELECT * FROM training_log ORDER BY _id')) {
      const ex = mapped.get(r.exercise_id);
      if (ex == null) continue;
      const k = setKey(ex, r);
      const n = have.get(k) ?? 0;
      if (n > 0) { have.set(k, n - 1); continue; }
      target.exec({
        sql: `INSERT INTO training_log (exercise_id, date, metric_weight, reps, unit, distance, duration_seconds)
              VALUES (?, ?, ?, ?, ?, ?, ?)`,
        bind: [ex, r.date, r.metric_weight, r.reps, r.unit ?? 0, r.distance ?? 0, r.duration_seconds ?? 0],
      });
      result.sets++;
    }

    // ── day notes and body weight: only for dates the target has none ───
    const commented = new Set(all<{ date: string }>(target, 'SELECT date FROM WorkoutComment').map((r) => r.date));
    for (const r of all<{ date: string; comment: string }>(source, 'SELECT date, comment FROM WorkoutComment ORDER BY _id')) {
      if (commented.has(r.date) || !r.comment?.trim()) continue;
      target.exec({ sql: 'INSERT INTO WorkoutComment (date, comment) VALUES (?, ?)', bind: [r.date, r.comment] });
      commented.add(r.date);
      result.comments++;
    }
    const weighed = new Set(all<{ date: string }>(target, 'SELECT date FROM BodyWeight').map((r) => r.date));
    for (const r of all<any>(source, 'SELECT date, body_weight_metric, body_fat, comments FROM BodyWeight ORDER BY _id')) {
      if (weighed.has(r.date)) continue;
      target.exec({
        sql: 'INSERT INTO BodyWeight (date, body_weight_metric, body_fat, comments) VALUES (?, ?, ?, ?)',
        bind: [r.date, r.body_weight_metric, r.body_fat ?? 0, r.comments ?? null],
      });
      weighed.add(r.date);
      result.bodyWeights++;
    }

    target.exec('COMMIT');
  } catch (e) {
    target.exec('ROLLBACK');
    throw e;
  }
  return result;
}

export function mergedAnything(r: MergeResult): boolean {
  return r.sets + r.exercises + r.categories + r.comments + r.bodyWeights > 0;
}
