export function ScoreRing({
  score,
  label,
  size = 96,
  strokeWidth = 7,
  accent = 'emerald',
}: {
  score: number;
  label: string;
  size?: number;
  strokeWidth?: number;
  accent?: 'emerald' | 'indigo' | 'cyan' | 'amber';
}) {
  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  const r = (size - strokeWidth) / 2;
  const circ = 2 * Math.PI * r;
  const offset = circ - (clamped / 100) * circ;

  const stroke = {
    emerald: '#5eaa8c',
    indigo: '#7c84ad',
    cyan: '#6899c7',
    amber: '#cc9b4b',
  }[accent];

  return (
    <div className="flex flex-col items-center gap-2">
      <div className="relative" style={{ width: size, height: size }}>
        <svg width={size} height={size} className="-rotate-90">
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke="rgba(236,233,227,0.08)"
            strokeWidth={strokeWidth}
          />
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke={stroke}
            strokeWidth={strokeWidth}
            strokeDasharray={circ}
            strokeDashoffset={offset}
            strokeLinecap="round"
            className="transition-all duration-700 ease-out"
          />
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span className="text-2xl font-semibold tracking-tight text-zinc-50 tabular-nums">{clamped}</span>
          <span className="text-[10px] uppercase tracking-wider text-zinc-500">/100</span>
        </div>
      </div>
      <span className="text-xs font-medium text-zinc-400">{label}</span>
    </div>
  );
}
