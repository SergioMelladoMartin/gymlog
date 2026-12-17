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

/** Flat front/back figure. Limb positions match on both sides so the pair reads as one person. */
const FRONT: Record<MuscleRegion, string[]> = {
  shoulders: [
    'M90 68C78 64 58 66 46 82C40 92 44 108 56 112L72 104C80 98 88 88 92 76Z',
    'M110 68C122 64 142 66 154 82C160 92 156 108 144 112L128 104C120 98 112 88 108 76Z',
  ],
  chest: [
    'M72 96C72 86 84 78 100 78C116 78 128 86 128 96L132 130C132 150 118 162 100 164C82 162 68 150 68 130Z',
  ],
  biceps: [
    'M48 108C36 116 30 136 32 160C34 172 48 174 54 164L62 132C60 116 56 106 48 108Z',
    'M152 108C164 116 170 136 168 160C166 172 152 174 146 164L138 132C140 116 144 106 152 108Z',
  ],
  forearms: [
    'M34 166C26 184 26 210 32 232C36 242 50 240 54 228L60 176C52 166 42 164 34 166Z',
    'M166 166C174 184 174 210 168 232C164 242 150 240 146 228L140 176C148 166 158 164 166 166Z',
  ],
  core: [
    'M78 162H122C126 164 128 178 124 202L118 230C112 242 100 246 100 246C100 246 88 242 82 230L76 202C72 178 74 164 78 162Z',
  ],
  legs: [
    'M76 238L98 246L94 358C92 372 74 374 70 360L60 260C60 246 66 238 76 238Z',
    'M124 238L102 246L106 358C108 372 126 374 130 360L140 260C140 246 134 238 124 238Z',
    'M74 348L96 348L92 412C90 426 74 426 72 412Z',
    'M104 348L128 348L128 412C126 426 110 426 108 412Z',
  ],
  triceps: [],
  back: [],
};

const BACK: Record<MuscleRegion, string[]> = {
  shoulders: [
    'M90 68C78 64 58 66 46 82C40 92 44 108 56 112L72 104C80 98 88 88 92 76Z',
    'M110 68C122 64 142 66 154 82C160 92 156 108 144 112L128 104C120 98 112 88 108 76Z',
  ],
  back: [
    'M74 76C74 68 86 62 100 62C114 62 126 68 126 76L134 108C124 122 100 128 100 128C100 128 76 122 66 108Z',
    'M66 114L134 114C140 134 138 166 124 188L100 198L76 188C62 166 60 134 66 114Z',
    'M80 192H120L116 232C110 244 90 244 84 232Z',
  ],
  triceps: [
    'M48 108C36 116 30 136 32 160C34 172 48 174 54 164L62 132C60 116 56 106 48 108Z',
    'M152 108C164 116 170 136 168 160C166 172 152 174 146 164L138 132C140 116 144 106 152 108Z',
  ],
  forearms: [
    'M34 166C26 184 26 210 32 232C36 242 50 240 54 228L60 176C52 166 42 164 34 166Z',
    'M166 166C174 184 174 210 168 232C164 242 150 240 146 228L140 176C148 166 158 164 166 166Z',
  ],
  legs: [
    'M72 230C72 224 84 218 100 218C116 218 128 224 128 230C136 250 128 274 100 278C72 274 64 250 72 230Z',
    'M74 272L98 278L94 360C90 374 72 372 70 358L64 290Z',
    'M126 272L102 278L106 360C110 374 128 372 130 358L136 290Z',
    'M74 348L96 348L92 412C90 426 74 426 72 412Z',
    'M104 348L128 348L128 412C126 426 110 426 108 412Z',
  ],
  chest: [],
  biceps: [],
  core: [],
};

const DECOR = {
  head: 'M100 14C114 14 124 26 124 40C124 54 114 64 100 64C86 64 76 54 76 40C76 26 86 14 100 14Z',
  neck: 'M91 60H109L106 76H94Z',
  handL: 'M32 232C24 246 32 262 48 256L56 230Z',
  handR: 'M168 232C176 246 168 262 152 256L144 230Z',
  footL: 'M66 420H98L104 440C104 450 62 450 64 440Z',
  footR: 'M102 420H134L136 440C136 450 96 450 96 440Z',
};

function muscleFill(level: number): string {
  if (level <= 0) return 'color-mix(in srgb, var(--color-muted) 26%, var(--color-bg))';
  const mix = [0, 40, 60, 80, 100][level] ?? 100;
  return `color-mix(in srgb, var(--color-accent) ${mix}%, var(--color-bg))`;
}

function RegionShapes({
  region,
  paths,
  level,
  active,
  label,
  onSelect,
}: {
  region: MuscleRegion;
  paths: string[];
  level: number;
  active: MuscleRegion | null;
  label: string;
  onSelect: (region: MuscleRegion) => void;
}) {
  if (!paths.length) return null;
  const hot = active === region;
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
      {paths.map((d) => (
        <path
          key={d}
          d={d}
          fill={muscleFill(level)}
          stroke={hot ? 'var(--color-accent)' : 'color-mix(in srgb, var(--color-bg) 55%, transparent)'}
          strokeWidth={hot ? 2.25 : 1.4}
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
  parts: Record<MuscleRegion, string[]>;
  levels: Record<MuscleRegion, number>;
  active: MuscleRegion | null;
  labelFor: (region: MuscleRegion) => string;
  onSelect: (region: MuscleRegion) => void;
}) {
  const decor = 'color-mix(in srgb, var(--color-muted) 18%, var(--color-bg))';
  return (
    <figure className="min-w-0">
      <svg viewBox="0 0 200 460" className="mx-auto h-64 w-auto max-w-full sm:h-72" role="img" aria-label={title}>
        {[DECOR.head, DECOR.neck, DECOR.handL, DECOR.handR, DECOR.footL, DECOR.footR].map((d) => (
          <path key={d} d={d} fill={decor} aria-hidden="true" />
        ))}
        {MUSCLE_REGIONS.map((region) => (
          <RegionShapes
            key={region}
            region={region}
            paths={parts[region]}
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
