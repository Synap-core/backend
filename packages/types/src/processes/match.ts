/**
 * When a word match is worth offering, ONE rule for every surface that
 * suggests a playbook from words (the command bar, a goal's criterion): at
 * least this many of the words are found in it. The match door reads a
 * playbook's name, description and triggers together, and one shared word is
 * how most playbooks match most sentences.
 */
export const STRONG_MATCH_TERMS = 2;

/** Do this match row's `intent` signals carry enough different words? */
export function isStrongWordMatch(
  signals: ReadonlyArray<{ type: string; terms?: readonly string[] }>
): boolean {
  const named = new Set(
    signals.filter((s) => s.type === "intent").flatMap((s) => s.terms ?? [])
  );
  return named.size >= STRONG_MATCH_TERMS;
}
