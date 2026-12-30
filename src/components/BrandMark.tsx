interface BrandMarkProps {
  size?: number;
  className?: string;
}

export function BrandMark({size = 34, className = ''}: BrandMarkProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 40 40"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="bm-core-light" x1="6" y1="6" x2="34" y2="34" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#38BDF8" />
          <stop offset="52%" stopColor="#2563EB" />
          <stop offset="100%" stopColor="#4F46E5" />
        </linearGradient>
        <linearGradient id="bm-ring-light" x1="2" y1="30" x2="38" y2="10" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#0EA5E9" stopOpacity="0.2" />
          <stop offset="50%" stopColor="#2563EB" stopOpacity="0.95" />
          <stop offset="100%" stopColor="#38BDF8" stopOpacity="0.35" />
        </linearGradient>
      </defs>
      <rect
        width="40"
        height="40"
        rx="12"
        fill="#FFFFFF"
        stroke="rgba(15,23,42,0.1)"
      />
      <circle cx="20" cy="20" r="9.2" fill="url(#bm-core-light)" />
      <ellipse
        cx="20"
        cy="20"
        rx="15"
        ry="5.8"
        transform="rotate(-24 20 20)"
        stroke="url(#bm-ring-light)"
        strokeWidth="1.8"
      />
      <circle cx="31.2" cy="13.5" r="2.2" fill="#0EA5E9" />
    </svg>
  );
}
