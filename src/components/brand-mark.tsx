import { MARK } from "@/lib/brand";
import { cn } from "@/lib/utils";

/** The app's mark in the accent colour. Decorative: its name stands by it. */
export function BrandMark({ className }: { className?: string }) {
  const { size, radius, dots, line, check } = MARK;
  return (
    <svg
      viewBox={`0 0 ${String(size)} ${String(size)}`}
      aria-hidden
      className={cn("size-6 shrink-0", className)}
    >
      <rect width={size} height={size} rx={radius} className="fill-primary" />
      <g
        fill="none"
        className="stroke-primary-foreground"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d={line.d} strokeWidth={line.width} />
        {dots.map((dot) => (
          <circle
            key={dot.cx}
            {...dot}
            className="fill-primary-foreground"
            stroke="none"
          />
        ))}
        <path d={check.d} strokeWidth={check.width} />
      </g>
    </svg>
  );
}
