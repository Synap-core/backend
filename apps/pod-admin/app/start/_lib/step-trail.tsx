/**
 * The step trail: one segment per step, the steps done softer than the one
 * the person is at. A mark, read at a glance; the "Step n of m" words beside
 * it say the same for a reader that cannot see it (it is `aria-hidden`).
 * Shared by the `/start` frame and the console's "Continue setup" line.
 */
export function StartStepTrail({
  n,
  of,
  className = "",
}: {
  n: number;
  of: number;
  className?: string;
}) {
  return (
    <span className={`flex gap-1 ${className}`} aria-hidden>
      {Array.from({ length: of }, (_, i) => (
        <i
          key={i}
          className={`h-1 flex-1 rounded-full ${
            i < n - 1
              ? "bg-primary/60"
              : i === n - 1
                ? "bg-primary"
                : "bg-foreground/10"
          }`}
        />
      ))}
    </span>
  );
}
