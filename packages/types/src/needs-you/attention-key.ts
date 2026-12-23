/**
 * What a needs-you item counts as: its group when it has one, else itself.
 * Counting distinct keys, not rows, is what makes the headline count items
 * (several rows of one session are one thing to look at).
 */
export function distinctKeyOf(row: {
  attentionKey: string;
  groupKey?: string | null;
}): string {
  return row.groupKey ?? row.attentionKey;
}
