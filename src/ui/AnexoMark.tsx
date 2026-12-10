export function AnexoMark({
  size = 24,
  className = 'ax-mark',
}: {
  size?: number;
  className?: string;
}) {
  return (
    <span className={className} style={{ width: size, height: size }} aria-hidden="true">
      <svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
        <defs>
          {/* Every instance carries the same defs. Duplicate ids in one shadow
              root resolve to the first matching gradient, and objectBoundingBox
              coordinates keep that shared gradient correct for each mark size. */}
          <linearGradient id="ax-brand-bg" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#1a73e8" />
            <stop offset="52%" stopColor="#4285f4" />
            <stop offset="100%" stopColor="#6e56cf" />
          </linearGradient>
          <linearGradient id="ax-brand-spark" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#1a73e8" />
            <stop offset="52%" stopColor="#7c5dfa" />
            <stop offset="100%" stopColor="#e05c7a" />
          </linearGradient>
        </defs>
        <rect x="1" y="1" width="22" height="22" rx="6" fill="url(#ax-brand-bg)" />
        <rect
          x="1.5"
          y="1.5"
          width="21"
          height="21"
          rx="5.5"
          fill="none"
          stroke="#ffffff"
          strokeOpacity="0.22"
          strokeWidth="0.75"
        />
        <rect x="7" y="5.1" width="11.5" height="6.4" rx="2.1" fill="#ffffff" fillOpacity="0.4" />
        <path
          d="M4.5 7.9C4.5 6.74 5.44 5.8 6.6 5.8H9.85C10.42 5.8 10.96 6.04 11.34 6.47L12.26 7.5H17.4C18.56 7.5 19.5 8.44 19.5 9.6V16.7C19.5 17.86 18.56 18.8 17.4 18.8H6.6C5.44 18.8 4.5 17.86 4.5 16.7V7.9Z"
          fill="#ffffff"
        />
        <path
          d="M12 9.3C12.35 11.65 13.5 12.8 15.85 13.15C13.5 13.5 12.35 14.65 12 17C11.65 14.65 10.5 13.5 8.15 13.15C10.5 12.8 11.65 11.65 12 9.3Z"
          fill="url(#ax-brand-spark)"
        />
      </svg>
    </span>
  );
}

export function SessionLauncherMark({
  size = 22,
  open = false,
  className = 'ax-sidebar-launcher__mark',
}: {
  size?: number;
  open?: boolean;
  className?: string;
}) {
  const strokePaint = open ? 'currentColor' : 'url(#ax-launcher-stroke)';
  const sparkPaint = open ? 'currentColor' : 'url(#ax-launcher-spark)';

  return (
    <span className={className} style={{ width: size, height: size }} aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <linearGradient id="ax-launcher-stroke" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#1a73e8" />
            <stop offset="58%" stopColor="#4285f4" />
            <stop offset="100%" stopColor="#6e56cf" />
          </linearGradient>
          <linearGradient id="ax-launcher-spark" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#4285f4" />
            <stop offset="52%" stopColor="#8b5cf6" />
            <stop offset="100%" stopColor="#e05c7a" />
          </linearGradient>
        </defs>
        {/* Subtle stacked annex tab behind the folder */}
        <path
          d="M7.6 5.2H16.8C17.85 5.2 18.7 6.05 18.7 7.1V7.65H12.3L11.55 6.8C11.15 6.34 10.58 6.08 9.97 6.08H6.5C6.75 5.56 7.15 5.2 7.6 5.2Z"
          fill={strokePaint}
          fillOpacity={open ? 0.34 : 0.28}
        />
        {/* Main organizer folder silhouette */}
        <path
          d="M3.6 8.15C3.6 6.96 4.56 6 5.75 6H9.45C10.06 6 10.64 6.26 11.04 6.72L12.05 7.85H18.25C19.44 7.85 20.4 8.81 20.4 10V17.15C20.4 18.34 19.44 19.3 18.25 19.3H5.75C4.56 19.3 3.6 18.34 3.6 17.15V8.15Z"
          fill={strokePaint}
          fillOpacity={open ? 0.18 : 0.1}
          stroke={strokePaint}
          strokeWidth="1.7"
          strokeLinejoin="round"
        />
        {/* Session list lines inside left half */}
        <line
          x1="6.8"
          y1="12.1"
          x2="11.1"
          y2="12.1"
          stroke={strokePaint}
          strokeWidth="1.65"
          strokeLinecap="round"
        />
        <line
          x1="6.8"
          y1="15.1"
          x2="9.9"
          y2="15.1"
          stroke={strokePaint}
          strokeWidth="1.65"
          strokeLinecap="round"
          strokeOpacity={open ? 0.85 : 0.78}
        />
        {/* Gemini spark accent inside right half */}
        <path
          d="M15.4 10.9C15.65 12.48 16.42 13.25 18 13.5C16.42 13.75 15.65 14.52 15.4 16.1C15.15 14.52 14.38 13.75 12.8 13.5C14.38 13.25 15.15 12.48 15.4 10.9Z"
          fill={sparkPaint}
        />
      </svg>
    </span>
  );
}
