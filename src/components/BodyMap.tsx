import { useMemo, useState } from 'react';
import { useLocale } from '../hooks/useLocale';
import {
  aggregateMuscles,
  intensityLevel,
  MUSCLE_REGIONS,
  type CategoryStat,
  type MuscleRegion,
} from '../lib/muscleMap';

type Metric = 'sets' | 'volume';

/** One continuous body. Left-side limbs are mirrored so front and back match. */
const HEAD = 'M100 16C116 16 128 30 128 48C128 66 116 80 100 80C84 80 72 66 72 48C72 30 84 16 100 16Z';
const NECK = 'M84 56C90 78 110 78 116 56L122 114C110 124 90 124 78 114Z';
const TORSO = 'M42 126C34 102 56 82 80 78C92 76 108 76 120 78C144 82 166 102 158 126C174 140 180 158 168 174C158 186 144 192 132 198L126 224C122 242 114 254 100 258C86 254 78 242 74 224L68 198C56 192 42 186 32 174C20 158 26 140 42 126Z';
const ARM = 'M46 118C26 132 16 160 18 190C20 214 22 222 20 230C16 252 18 268 30 276C40 284 54 280 56 268C58 256 58 236 58 216L62 186C66 162 70 142 72 128C74 116 58 108 46 118Z';
const HAND = 'M26 262C20 274 22 292 34 298C46 304 58 294 56 280C54 268 42 256 32 258C28 258 26 260 26 262Z';
const LEG = 'M68 236C54 248 48 278 50 316C52 354 54 386 52 416C50 438 52 454 62 462C76 472 96 466 94 448L96 424C98 394 100 362 100 332C100 298 102 270 106 252L102 238C92 232 78 228 68 236Z';

type Piece = { d: string; mirror?: boolean };

const DELT = 'M48 116C36 122 30 140 38 154C48 164 66 158 74 142C78 130 68 114 54 112C50 112 48 114 48 116Z';
const PEC = 'M76 116C76 104 88 98 100 102L100 150C88 156 74 144 74 126C74 120 74 118 76 116Z';
const ABS = 'M84 158H116C118 178 116 202 110 220C106 232 100 238 100 238C100 238 94 232 90 220C84 202 82 178 84 158Z';
const UPPER_ARM = 'M32 148C26 166 24 190 30 208C38 218 52 212 54 198L58 162C54 148 44 138 32 148Z';
const FOREARM = 'M28 214C22 234 22 256 30 270C36 278 50 272 52 258L56 224C50 212 38 208 28 214Z';
const QUAD = 'M70 244L100 256L96 340C90 358 74 354 72 336L62 270C62 252 66 242 70 244Z';
const CALF = 'M64 344L98 350L94 430C92 444 68 444 66 428Z';
const TRAPS = 'M66 104C78 92 122 92 134 104L140 136C122 150 78 150 60 136Z';
const LATS = 'M62 140L138 140C144 164 138 190 122 210L100 220L78 210C62 190 56 164 62 140Z';
const LOWER_BACK = 'M82 212H118L112 242C106 252 94 252 88 242Z';
const GLUTE = 'M76 230C72 242 78 262 92 268C98 270 100 262 100 250C100 236 94 224 86 222C80 222 76 224 76 230Z';
const HAM = 'M70 264L98 276L94 340C88 356 74 352 72 334L62 286Z';

const FRONT: Record<MuscleRegion, Piece[]> = {
  shoulders: [{ d: DELT, mirror: true }],
  chest: [{ d: PEC, mirror: true }],
  core: [{ d: ABS }],
  biceps: [{ d: UPPER_ARM, mirror: true }],
  forearms: [{ d: FOREARM, mirror: true }],
  legs: [{ d: QUAD, mirror: true }, { d: CALF, mirror: true }],
  triceps: [],
  back: [],
};

const BACK: Record<MuscleRegion, Piece[]> = {
  shoulders: [{ d: DELT, mirror: true }],
  back: [{ d: TRAPS }, { d: LATS }, { d: LOWER_BACK }],
  triceps: [{ d: UPPER_ARM, mirror: true }],
  forearms: [{ d: FOREARM, mirror: true }],
  legs: [{ d: GLUTE, mirror: true }, { d: HAM, mirror: true }, { d: CALF, mirror: true }],
  chest: [],
  biceps: [],
  core: [],
};

function muscleFill(level: number): string {
  if (level <= 0) return 'color-mix(in srgb, var(--color-muted) 26%, var(--color-bg))';
  const mix = [0, 40, 60, 80, 100][level] ?? 100;
  return `color-mix(in srgb, var(--color-accent) ${mix}%, var(--color-bg))`;
}

function Silhouette() {
  const fill = 'color-mix(in srgb, var(--color-muted) 20%, var(--color-bg))';
  const stroke = 'color-mix(in srgb, var(--color-fg) 16%, transparent)';
  const common = { fill, stroke, strokeWidth: 1.5, strokeLinejoin: 'round' as const };
  return (
    <g aria-hidden="true">
      <path d={TORSO} {...common} />
      <path d={ARM} {...common} />
      <path d={HAND} {...common} />
      <path d={LEG} {...common} />
      <g transform="translate(200 0) scale(-1 1)">
        <path d={ARM} {...common} />
        <path d={HAND} {...common} />
        <path d={LEG} {...common} />
      </g>
      <path d={NECK} {...common} />
      <path d={HEAD} {...common} />
    </g>
  );
}

function RegionShapes({
  region,
  pieces,
  level,
  active,
  label,
  onSelect,
}: {
  region: MuscleRegion;
  pieces: Piece[];
  level: number;
  active: MuscleRegion | null;
  label: string;
  onSelect: (region: MuscleRegion) => void;
}) {
  if (!pieces.length) return null;
  const hot = active === region;
  const stroke = hot ? 'var(--color-accent)' : 'color-mix(in srgb, var(--color-bg) 72%, transparent)';
  const copies = pieces.flatMap((piece, index) => {
    const sides = piece.mirror ? [undefined, 'translate(200 0) scale(-1 1)'] : [undefined];
    return sides.map((transform, side) => ({ key: `${index}-${side}`, d: piece.d, transform }));
  });
  return (
    <g
      role="button"
      tabIndex={0}
      aria-label={label}
      aria-pressed={hot}
      onClick={() => onSelect(region)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect(region);
        }
      }}
      className="cursor-pointer outline-none"
    >
      {copies.map((piece) => (
        <path
          key={piece.key}
          d={piece.d}
          transform={piece.transform}
          fill={muscleFill(level)}
          stroke={stroke}
          strokeWidth={hot ? 2.2 : 1.15}
          strokeLinejoin="round"
        />
      ))}
    </g>
  );
}

function Figure({
  title,
  parts,
  levels,
  active,
  labelFor,
  onSelect,
}: {
  title: string;
  parts: Record<MuscleRegion, Piece[]>;
  levels: Record<MuscleRegion, number>;
  active: MuscleRegion | null;
  labelFor: (region: MuscleRegion) => string;
  onSelect: (region: MuscleRegion) => void;
}) {
  return (
    <figure className="min-w-0">
      <svg viewBox="0 0 200 488" className="mx-auto h-72 w-auto max-w-full sm:h-80" role="img" aria-label={title}>
        <Silhouette />
        {MUSCLE_REGIONS.map((region) => (
          <RegionShapes
            key={region}
            region={region}
            pieces={parts[region]}
            level={levels[region]}
            active={active}
            label={labelFor(region)}
            onSelect={onSelect}
          />
        ))}
      </svg>
      <figcaption className="text-center text-[11px] font-medium uppercase tracking-wider text-muted">
        {title}
      </figcaption>
    </figure>
  );
}

export default function BodyMap({ categories }: { categories: CategoryStat[] }) {
  const { t, fmt } = useLocale();
  const [metric, setMetric] = useState<Metric>('sets');
  const [picked, setPicked] = useState<MuscleRegion | null>(null);

  const { regions, cardio, other } = useMemo(() => aggregateMuscles(categories), [categories]);

  const levels = useMemo(() => {
    const max = Math.max(0, ...MUSCLE_REGIONS.map((r) => (metric === 'sets' ? regions[r].sets : regions[r].volume)));
    const out = {} as Record<MuscleRegion, number>;
    for (const region of MUSCLE_REGIONS) {
      const value = metric === 'sets' ? regions[region].sets : regions[region].volume;
      out[region] = intensityLevel(value, max);
    }
    return out;
  }, [regions, metric]);

  const active = useMemo(() => {
    if (picked) return picked;
    let best: MuscleRegion | null = null;
    let bestValue = 0;
    for (const region of MUSCLE_REGIONS) {
      const value = metric === 'sets' ? regions[region].sets : regions[region].volume;
      if (value > bestValue) {
        bestValue = value;
        best = region;
      }
    }
    return best;
  }, [picked, regions, metric]);

  const activeStat = active ? regions[active] : null;
  const activeValue = activeStat ? (metric === 'sets' ? activeStat.sets : activeStat.volume) : 0;
  const total = MUSCLE_REGIONS.reduce(
    (sum, region) => sum + (metric === 'sets' ? regions[region].sets : regions[region].volume),
    0,
  );
  const pct = total > 0 ? Math.round((activeValue / total) * 100) : 0;
  const labelFor = (region: MuscleRegion) => t(`stats.muscle.${region}`);

  return (
    <div className="card mb-5 p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="section-title">{t('stats.bodyMap')}</div>
        <div className="flex gap-1 rounded-full border border-border bg-card p-0.5 text-[11px] font-medium" role="group" aria-label={t('stats.bodyMap')}>
          {(['sets', 'volume'] as const).map((id) => (
            <button
              key={id}
              type="button"
              aria-pressed={metric === id}
              onClick={() => setMetric(id)}
              className={`rounded-full px-3 py-1 transition ${metric === id ? 'btn-accent' : 'text-muted hover:text-fg'}`}
            >
              {id === 'sets' ? t('stats.bodySets') : t('stats.bodyKg')}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <Figure title={t('stats.bodyFront')} parts={FRONT} levels={levels} active={active} labelFor={labelFor} onSelect={setPicked} />
        <Figure title={t('stats.bodyBack')} parts={BACK} levels={levels} active={active} labelFor={labelFor} onSelect={setPicked} />
      </div>

      <div className="mt-3 flex items-center justify-center gap-1.5 text-[10px] text-muted" aria-hidden="true">
        <span>{t('stats.bodyLess')}</span>
        {[0, 1, 2, 3, 4].map((level) => (
          <span key={level} className="h-2.5 w-2.5 rounded-sm" style={{ background: muscleFill(level) }} />
        ))}
        <span>{t('stats.bodyMore')}</span>
      </div>

      <div className="mt-3 rounded-xl bg-elevated/50 px-3 py-2.5 text-sm">
        {active && activeStat ? (
          <>
            <div className="font-medium">{labelFor(active)}</div>
            <div className="mt-0.5 tabular-nums text-muted">
              {activeValue > 0
                ? `${t('stats.bodyDetail', { sets: fmt(activeStat.sets), vol: fmt(Math.round(activeStat.volume)) })} · ${t('stats.bodyShare', { pct })}`
                : t('stats.bodyEmpty')}
            </div>
          </>
        ) : (
          <div className="text-muted">{t('stats.bodyHint')}</div>
        )}
      </div>

      {cardio.sets > 0 && (
        <p className="mt-3 text-center text-xs text-muted">{t('stats.bodyCardio', { n: fmt(cardio.sets) })}</p>
      )}
      {other.length > 0 && (
        <p className="mt-1 text-center text-[11px] text-muted">{t('stats.bodyOther')}</p>
      )}
    </div>
  );
}
