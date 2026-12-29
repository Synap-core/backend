/**
 * "Tools offered to your team": what a switch sends. The pod keeps ONE list
 * (`connectors.setTeamTools`): a pod that never chose offers every tool, so
 * the first switch off turns "every tool" into the full list minus that tool.
 */

export interface TeamToolsRead {
  restricted: boolean;
  offered: readonly string[];
}

/** Is this tool offered under the setting as read? */
export function isToolOffered(state: TeamToolsRead, id: string): boolean {
  return !state.restricted || state.offered.includes(id);
}

/** The list to send after switching `id` on or off. */
export function nextOffered(
  state: TeamToolsRead,
  allIds: readonly string[],
  id: string,
  on: boolean
): string[] {
  const current = state.restricted ? [...state.offered] : [...allIds];
  const without = current.filter((x) => x !== id);
  return on ? [...without, id] : without;
}
