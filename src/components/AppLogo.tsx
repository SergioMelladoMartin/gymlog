import { LOGO_BAR, LOGO_PLATES, LOGO_ROTATION } from './logoMark';

interface Props {
  size?: number;
  className?: string;
}

/** Chunky dumbbell silhouette, rotated like the previous mark.
 *  Uses `currentColor` so the chrome can place it on the lime tile. */
export default function AppLogo({ size = 18, className }: Props) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      className={className}
      aria-hidden="true"
    >
      <g transform={LOGO_ROTATION}>
        <rect x={LOGO_BAR.x} y={LOGO_BAR.y} width={LOGO_BAR.width} height={LOGO_BAR.height} rx={LOGO_BAR.rx} />
        {LOGO_PLATES.map((plate) => (
          <rect key={plate.x} x={plate.x} y={plate.y} width={plate.width} height={plate.height} rx={plate.rx} />
        ))}
      </g>
    </svg>
  );
}
