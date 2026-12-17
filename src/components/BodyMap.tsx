import { useMemo, useState } from 'react';
import { useLocale } from '../hooks/useLocale';
import {
  BODY_BACK,
  BODY_BACK_OUTLINE,
  BODY_BACK_VIEWBOX,
  BODY_FRONT,
  BODY_FRONT_OUTLINE,
  BODY_FRONT_VIEWBOX,
  type BodyPartPaths,
} from '../lib/bodyHighlighter';
import {
  aggregateMuscles,
  intensityLevel,
  MUSCLE_REGIONS,
  type CategoryStat,
  type MuscleRegion,
} from '../lib/muscleMap';

type Metric = 'sets' | 'volume';

/** Existing slugs from react-native-body-highlighter, grouped into gymlog's regions.
 *  Every leg slug shares one Pierna block. Head, hands and joints stay unpainted. */
const SLUG_REGION: Record<string, MuscleRegion | null> = {
  chest: 'chest',
  obliques: 'core',
  abs: 'core',
  biceps: 'biceps',
  triceps: 'triceps',
  trapezius: 'back',
  'upper-back': 'back',
  'lower-back': 'back',
  deltoids: 'shoulders',
  forearm: 'forearms',
  adductors: 'legs',
  abductors: 'legs',
  quadriceps: 'legs',
  tibialis: 'legs',
  calves: 'legs',
  gluteal: 'legs',
  hamstring: 'legs',
  neck: null,
  knees: null,
  hands: null,
  ankles: null,
  feet: null,
  head: null,
  hair: null,
};

function muscleFill(level: number): string {
  if (level <= 0) return 'color-mix(in srgb, var(--color-muted) 28%, var(--color-bg))';
  const mix = [0, 40, 60, 80, 100][level] ?? 100;
  return `color-mix(in srgb, var(--color-accent) ${mix}%, var(--color-bg))`;
}

function Figure({
  title,
  parts,
  outline,
  viewBox,
  levels,
  active,
  labelFor,
  onSelect,
}: {
  title: string;
  parts: BodyPartPaths[];
  outline: string;
  viewBox: string;
  levels: Record<MuscleRegion, number>;
  active: MuscleRegion | null;
  labelFor: (region: MuscleRegion) => string;
  onSelect: (region: MuscleRegion) => void;
}) {
  const seen = new Set<MuscleRegion>();
  return (
    <figure className="min-w-0">
      <svg viewBox={viewBox} className="mx-auto h-72 w-auto max-w-full sm:h-80" role="img" aria-label={title}>
        {parts.map((part) => {
          const region = SLUG_REGION[part.slug] ?? null;
          const level = region ? levels[region] : 0;
          const hot = Boolean(region && active === region);
          const tabbable = Boolean(region && !seen.has(region));
          if (region) seen.add(region);
          return (
            <g
              key={part.slug}
              role={region ? 'button' : undefined}
              tabIndex={tabbable ? 0 : undefined}
              aria-label={region ? labelFor(region) : undefined}
              aria-pressed={region ? hot : undefined}
              aria-hidden={region && !tabbable ? true : undefined}
              onClick={region ? () => onSelect(region) : undefined}
              onKeyDown={
                region
                  ? (e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onSelect(region);
                      }
                    }
                  : undefined
              }
              className={region ? 'cursor-pointer outline-none' : undefined}
            >
              {part.paths.map((d, index) => (
                <path
                  key={index}
                  d={d}
                  fill={muscleFill(level)}
                  stroke={hot ? 'var(--color-accent)' : 'var(--color-bg)'}
                  strokeWidth={hot ? 2.4 : 1.4}
                  vectorEffect="non-scaling-stroke"
                  strokeLinejoin="round"
                />
              ))}
            </g>
          );
        })}
        <path
          d={outline}
          fill="none"
          stroke="color-mix(in srgb, var(--color-fg) 28%, transparent)"
          strokeWidth={1.6}
          vectorEffect="non-scaling-stroke"
          pointerEvents="none"
        />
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
        <Figure
          title={t('stats.bodyFront')}
          parts={BODY_FRONT}
          outline={BODY_FRONT_OUTLINE}
          viewBox={BODY_FRONT_VIEWBOX}
          levels={levels}
          active={active}
          labelFor={labelFor}
          onSelect={setPicked}
        />
        <Figure
          title={t('stats.bodyBack')}
          parts={BODY_BACK}
          outline={BODY_BACK_OUTLINE}
          viewBox={BODY_BACK_VIEWBOX}
          levels={levels}
          active={active}
          labelFor={labelFor}
          onSelect={setPicked}
        />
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
