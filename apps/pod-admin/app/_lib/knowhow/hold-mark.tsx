/**
 * How an agent holds a personality, as the grid draws it: a filled dot for the
 * default, a ring for "can also be", each with its word.
 */
export function HoldMark({
  hold,
  word,
}: {
  hold: "default" | "also";
  word: string;
}) {
  return (
    <span
      data-hold={hold}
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
