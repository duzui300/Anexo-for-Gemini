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
          <linearGradient id="ax-spark-gradient" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#4285f4" />
            <stop offset="48%" stopColor="#9b72cb" />
            <stop offset="100%" stopColor="#d96570" />
          </linearGradient>
        </defs>
        <path
          d="M12 2c.65 4.9 3.1 7.35 8 8-4.9.65-7.35 3.1-8 8-.65-4.9-3.1-7.35-8-8 4.9-.65 7.35-3.1 8-8Z"
          fill="url(#ax-spark-gradient)"
        />
        <path
          d="M18.7 15.3c.32 2.25 1.45 3.38 3.7 3.7-2.25.32-3.38 1.45-3.7 3.7-.32-2.25-1.45-3.38-3.7-3.7 2.25-.32 3.38-1.45 3.7-3.7Z"
          fill="url(#ax-spark-gradient)"
          opacity="0.9"
        />
      </svg>
    </span>
  );
}
