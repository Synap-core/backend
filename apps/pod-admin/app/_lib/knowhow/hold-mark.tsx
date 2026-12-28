import type { Hold } from "./agent-personality-writes";

/**
 * How an agent holds a personality: a filled dot for the default, a ring for
 * "can also be", each with its word. The one mark for the Personalities list
 * (who wears each one) and a personality's agents rail. `none` draws nothing.
 */
export function HoldMark({ hold, word }: { hold: Hold; word: string }) {
  if (hold === "none") return null;
  return (
    <span
      data-hold={hold}
      title={word}
      className="inline-flex items-center gap-2 whitespace-nowrap type-meta text-foreground/80"
    >
      <span
        aria-hidden
        className={`h-2.5 w-2.5 shrink-0 rounded-full ${hold === "default" ? "bg-foreground" : "ring-2 ring-inset ring-foreground"}`}
      />
      {word}
    </span>
  );
}
