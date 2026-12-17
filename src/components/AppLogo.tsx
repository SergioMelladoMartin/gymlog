interface Props {
  size?: number;
  className?: string;
}

/** Refined minimalist dumbbell mark. Uses `currentColor` so it adapts to
 *  the active theme and user accent colour inside UI chrome. */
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
      <g transform="rotate(-45 12 12)">
        {/* Center grip bar */}
        <rect x="7.6" y="10.65" width="8.8" height="2.7" rx="0.8" />
        {/* Inner plates */}
        <rect x="5.4" y="6.3" width="2.9" height="11.4" rx="1.25" />
        <rect x="15.7" y="6.3" width="2.9" height="11.4" rx="1.25" />
        {/* Outer plates */}
        <rect x="2.4" y="8.1" width="2.4" height="7.8" rx="1.1" />
        <rect x="19.2" y="8.1" width="2.4" height="7.8" rx="1.1" />
        {/* Bar end caps */}
        <rect x="1.0" y="10.75" width="1.1" height="2.5" rx="0.55" />
        <rect x="21.9" y="10.75" width="1.1" height="2.5" rx="0.55" />
      </g>
    </svg>
  );
}
