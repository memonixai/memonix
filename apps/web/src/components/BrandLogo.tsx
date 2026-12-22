import { useId } from "react";

interface BrandLogoProps {
  size?: "sm" | "md" | "lg";
  showWordmark?: boolean;
  subtitle?: string;
  className?: string;
}

const SIZE_MAP = {
  sm: { box: "h-8 w-8", title: "text-sm", sub: "text-[11px]" },
  md: { box: "h-10 w-10", title: "text-base", sub: "text-xs" },
  lg: { box: "h-12 w-12", title: "text-xl", sub: "text-xs" },
};

export function BrandLogo({
  size = "md",
  showWordmark = true,
  subtitle,
  className = "",
}: BrandLogoProps) {
  const uid = useId().replace(/:/g, "");
  const dims = SIZE_MAP[size];

  return (
    <div className={`inline-flex items-center gap-2.5 ${className}`}>
      <svg
        viewBox="0 0 64 64"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className={`${dims.box} shrink-0 drop-shadow-[0_0_12px_rgba(99,102,241,0.35)]`}
        aria-hidden="true"
      >
        <defs>
          <linearGradient id={`bg-${uid}`} x1="0" y1="0" x2="64" y2="64" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#1e1b4b" />
            <stop offset="100%" stopColor="#09090b" />
          </linearGradient>
          <linearGradient id={`mem-${uid}`} x1="14" y1="18" x2="50" y2="48" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#38bdf8" />
            <stop offset="50%" stopColor="#818cf8" />
            <stop offset="100%" stopColor="#c084fc" />
          </linearGradient>
        </defs>
        {/* Rounded app-icon badge */}
        <rect
          x="1"
          y="1"
          width="62"
          height="62"
          rx="16"
          fill={`url(#bg-${uid})`}
          stroke={`url(#mem-${uid})`}
          strokeOpacity="0.5"
          strokeWidth="2"
        />
        {/* Lowercase "m" drawn as one continuous memory trace */}
        <path
          d="M18 43V27a7 7 0 0 1 14 0V43M32 27a7 7 0 0 1 14 0V43"
          stroke={`url(#mem-${uid})`}
          strokeWidth="5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        {/* Memory nodes anchoring each stroke */}
        <circle cx="18" cy="44" r="4" fill="#38bdf8" stroke="#0b0a1a" strokeWidth="1.5" />
        <circle cx="32" cy="44" r="4" fill="#ffffff" stroke="#0b0a1a" strokeWidth="1.5" />
        <circle cx="46" cy="44" r="4" fill="#c084fc" stroke="#0b0a1a" strokeWidth="1.5" />
      </svg>

      {showWordmark && (
        <div className="min-w-0 leading-tight">
          <div className={`truncate font-semibold tracking-tight text-white ${dims.title}`}>
            Memonix
            <span className="bg-gradient-to-r from-sky-400 via-indigo-400 to-purple-400 bg-clip-text text-transparent">
              {" "}
              AI
            </span>
          </div>
          {subtitle && <div className={`truncate text-zinc-400 ${dims.sub}`}>{subtitle}</div>}
        </div>
      )}
    </div>
  );
}
