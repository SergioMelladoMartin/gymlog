import { beforeEach, describe, expect, it } from 'vitest';
import type { Database, Sqlite3Static } from '@sqlite.org/sqlite-wasm';
import { getDb, initMemoryDatabaseForTests } from '../src/lib/sqlite';
import {
  createCategory, createExercise, createSet, getExercises, getSetsForDate, setWorkoutComment,
  getWorkoutComment, weeklyStreak,
} from '../src/lib/queries';
import { mergeDatabases } from '../src/lib/merge';
import { isCardioCategory, regionForCategory } from '../src/lib/muscleMap';
import { foldText } from '../src/lib/text';
import { md5Hex } from '../src/lib/md5';

let sqlite3: Sqlite3Static;
let bench: number;

beforeEach(async () => {
  sqlite3 = await initMemoryDatabaseForTests();
  bench = getExercises().find((e) => e.name === 'Press Banca Plano (barra)')!.id;
});

/** An independent copy of the current database, as a conflict copy would be. */
function fork(): Database {
  const bytes = sqlite3.capi.sqlite3_js_db_export(getDb().pointer!);
  const copy = new sqlite3.oo1.DB();
  const p = sqlite3.wasm.allocFromTypedArray(bytes);
  sqlite3.capi.sqlite3_deserialize(
    copy.pointer!, 'main', p, bytes.byteLength, bytes.byteLength,
    sqlite3.capi.SQLITE_DESERIALIZE_RESIZEABLE | sqlite3.capi.SQLITE_DESERIALIZE_FREEONCLOSE,
  );
  return copy;
}

const insertSet = (db: Database, exercise: number, date: string, weight: number, reps: number) =>
  db.exec({
    sql: 'INSERT INTO training_log (exercise_id, date, metric_weight, reps) VALUES (?, ?, ?, ?)',
    bind: [exercise, date, weight, reps],
  });

describe('personal records', () => {
  it('flags the first set, then only real progress', () => {
    expect(createSet({ exercise_id: bench, date: '2026-01-01', weight_kg: 60, reps: 10 }))
      .toMatchObject({ pr_weight: true, pr_reps: true });
    // Same again: nothing beaten.
    expect(createSet({ exercise_id: bench, date: '2026-01-01', weight_kg: 60, reps: 10 }))
      .toMatchObject({ pr_weight: false, pr_reps: false });
    // Lighter with fewer reps than already done heavier: not a record.
    expect(createSet({ exercise_id: bench, date: '2026-01-03', weight_kg: 57, reps: 9 }))
      .toMatchObject({ pr_weight: false, pr_reps: false });
    // Lighter but more reps than ever at that weight or above.
    expect(createSet({ exercise_id: bench, date: '2026-01-03', weight_kg: 57, reps: 12 }))
      .toMatchObject({ pr_weight: false, pr_reps: true });
    // Heavier: weight record; fewer reps than the lighter sets is still the
    // most ever done at this weight or above.
    expect(createSet({ exercise_id: bench, date: '2026-01-05', weight_kg: 65, reps: 5 }))
      .toMatchObject({ pr_weight: true, pr_reps: true });
  });

  it('reports the same flags when the day is read back', () => {
    createSet({ exercise_id: bench, date: '2026-01-01', weight_kg: 60, reps: 10 });
    createSet({ exercise_id: bench, date: '2026-01-05', weight_kg: 60, reps: 8 });
    createSet({ exercise_id: bench, date: '2026-01-05', weight_kg: 62.5, reps: 8 });
    const day = getSetsForDate('2026-01-05');
    expect(day.map((s) => [s.pr_weight, s.pr_reps])).toEqual([[false, false], [true, true]]);
  });

  it('a set logged on an earlier date does not see later sets as "before"', () => {
    createSet({ exercise_id: bench, date: '2026-02-01', weight_kg: 100, reps: 5 });
    expect(createSet({ exercise_id: bench, date: '2026-01-01', weight_kg: 80, reps: 5 }))
      .toMatchObject({ pr_weight: true, pr_reps: true });
  });
});

describe('weekly streak', () => {
  // 2026-03-11 is a Wednesday.
  it('counts consecutive trained weeks back from this one', () => {
    expect(weeklyStreak(['2026-03-10', '2026-03-05', '2026-02-23'], '2026-03-11')).toBe(3);
  });
  it('lets the current week be empty', () => {
    expect(weeklyStreak(['2026-03-05', '2026-02-23'], '2026-03-11')).toBe(2);
  });
  it('breaks on a skipped week', () => {
    expect(weeklyStreak(['2026-03-10', '2026-02-23'], '2026-03-11')).toBe(1);
    expect(weeklyStreak(['2026-02-23'], '2026-03-11')).toBe(0);
    expect(weeklyStreak([], '2026-03-11')).toBe(0);
  });
  it('treats Sunday as the end of the week, not the start', () => {
    // Sunday 2026-03-08 belongs to the week of Monday 2026-03-02.
    expect(weeklyStreak(['2026-03-08'], '2026-03-09')).toBe(1);
    expect(weeklyStreak(['2026-03-08'], '2026-03-16')).toBe(0);
  });
});

describe('merging a conflict copy', () => {
  it('adds only what the copy has and the current data lacks', () => {
    createSet({ exercise_id: bench, date: '2026-01-01', weight_kg: 60, reps: 10 });
    const copy = fork(); // both sides share that first set

    // This device (the copy): two more sets, a new exercise in a new group, a note.
    insertSet(copy, bench, '2026-01-02', 62.5, 8);
    insertSet(copy, bench, '2026-01-02', 62.5, 8);
    copy.exec("INSERT INTO Category (name, colour, sort_order) VALUES ('Movilidad', 0, 99)");
    const mob = Number(copy.selectValue('SELECT last_insert_rowid()'));
    copy.exec({ sql: 'INSERT INTO exercise (name, category_id) VALUES (?, ?)', bind: ['Gato-Vaca', mob] });
    insertSet(copy, Number(copy.selectValue('SELECT last_insert_rowid()')), '2026-01-02', 0, 15);
    copy.exec("INSERT INTO WorkoutComment (date, comment) VALUES ('2026-01-02', 'desde el móvil')");

    // The other device (current data): one of those same sets, and its own note.
    createSet({ exercise_id: bench, date: '2026-01-02', weight_kg: 62.5, reps: 8 });
    createSet({ exercise_id: bench, date: '2026-01-03', weight_kg: 65, reps: 5 });
    setWorkoutComment('2026-01-02', 'desde el portátil');

    const result = mergeDatabases(getDb(), copy);
    expect(result).toEqual({ sets: 2, exercises: 1, categories: 1, comments: 0, bodyWeights: 0 });

    const jan2 = getSetsForDate('2026-01-02');
    expect(jan2.filter((s) => s.exercise_id === bench)).toHaveLength(2);
    expect(jan2.find((s) => s.exercise_name === 'Gato-Vaca')).toMatchObject({ reps: 15 });
    expect(getSetsForDate('2026-01-03')).toHaveLength(1);
    expect(getSetsForDate('2026-01-01')).toHaveLength(1);
    expect(getWorkoutComment('2026-01-02')).toBe('desde el portátil');

    // Merging the same copy again changes nothing.
    expect(mergeDatabases(getDb(), copy)).toEqual({ sets: 0, exercises: 0, categories: 0, comments: 0, bodyWeights: 0 });
    copy.close();
  });

  it('matches exercises by name even when the ids differ', () => {
    const copy = fork();
    // Each side creates a different exercise first, so the same name gets
    // different ids on each side.
    const legs = getExercises().find((e) => e.category_name === 'Pierna')!.category_id;
    createExercise('Solo Aquí', legs);
    const here = createExercise('Sissy Squat', legs);
    copy.exec({ sql: 'INSERT INTO exercise (name, category_id) VALUES (?, ?)', bind: ['sissy squat', legs] });
    const there = Number(copy.selectValue('SELECT last_insert_rowid()'));
    expect(there).not.toBe(here);
    insertSet(copy, there, '2026-01-02', 20, 12);

    expect(mergeDatabases(getDb(), copy)).toMatchObject({ sets: 1, exercises: 0 });
    expect(getSetsForDate('2026-01-02')[0].exercise_id).toBe(here);
    copy.close();
  });

  it('adds nothing at all if it fails half way', () => {
    const copy = fork();
    insertSet(copy, bench, '2026-01-02', 60, 10);
    copy.exec('DROP TABLE BodyWeight'); // the last step of the merge will throw
    expect(() => mergeDatabases(getDb(), copy)).toThrow();
    expect(getSetsForDate('2026-01-02')).toHaveLength(0);
    copy.close();
  });
});

describe('categories', () => {
  it('recognises cardio whatever the spelling', () => {
    expect(isCardioCategory('Cardio')).toBe(true);
    expect(isCardioCategory(' cardio ')).toBe(true);
    expect(isCardioCategory('CÁRDIO')).toBe(true);
    expect(isCardioCategory('Pecho')).toBe(false);
    expect(isCardioCategory(undefined)).toBe(false);
  });
  it('maps groups onto body regions without caring about accents', () => {
    expect(regionForCategory('Tríceps')).toBe('triceps');
    expect(regionForCategory('Glúteos')).toBe('legs');
    expect(regionForCategory('Movilidad')).toBeNull();
  });
  it('refuses a duplicate group name', () => {
    expect(() => createCategory('pecho', '#ff0000')).toThrow('DUPLICATE_CATEGORY');
  });
});

describe('helpers', () => {
  it('folds text for accent-insensitive search', () => {
    expect(foldText('Tríceps Polea')).toContain(foldText('triceps'));
    expect(foldText('  ÑANDÚ ')).toBe('nandu');
  });
  it('computes the MD5 Drive reports for uploads', () => {
    const enc = new TextEncoder();
    expect(md5Hex(enc.encode(''))).toBe('d41d8cd98f00b204e9800998ecf8427e');
    expect(md5Hex(enc.encode('The quick brown fox jumps over the lazy dog'))).toBe('9e107d9d372bb6826bd81d3542a419d6');
    // Longer than one 64-byte block, with a length that forces a second padding block.
    expect(md5Hex(enc.encode('a'.repeat(120)))).toBe('5f61c0ccad4cac44c75ff505e1f1e537');
  });
});
