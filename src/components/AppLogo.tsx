import { LOGO_BAR, LOGO_CIRCLES, LOGO_ROTATION } from './logoMark';

interface Props {
  size?: number;
  className?: string;
}

/** Two circles and a short bar, rotated like the previous dumbbell.
 *  Uses `currentColor` so it follows the theme and the accent in the chrome. */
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
        <circle cx={LOGO_CIRCLES[0].cx} cy={LOGO_CIRCLES[0].cy} r={LOGO_CIRCLES[0].r} />
        <rect x={LOGO_BAR.x} y={LOGO_BAR.y} width={LOGO_BAR.width} height={LOGO_BAR.height} rx={LOGO_BAR.rx} />
        <circle cx={LOGO_CIRCLES[1].cx} cy={LOGO_CIRCLES[1].cy} r={LOGO_CIRCLES[1].r} />
      </g>
    </svg>
  );
}
