/**
 * What the Extensions tab says about one extension, from what
 * `workspaces.extensions` answers. Pure: the row's counts, the details and
 * the switch-off confirmation all read these groups, so they cannot disagree.
 */
import type { AppRouter } from "@synap-core/api-types";
import type { inferRouterOutputs } from "@trpc/server";

type Outputs = inferRouterOutputs<AppRouter>["workspaces"];
export type SpaceExtension = Outputs["extensions"]["extensions"][number];
export type SwitchAnswer = Outputs["setExtension"];
type Adds = NonNullable<SpaceExtension["adds"]>;

/** What it adds, one key a sort; `unseen` only counts more of some of them. */
type AddedKey = Exclude<keyof Adds, "unseen">;

/**
 * One sort of thing an extension adds. `count` may exceed `names` (a home
 * block has no name; a name the reader may not see): the rest is said as a
 * number, never dropped.
 */
export interface AddedGroup {
  key: AddedKey;
  names: string[];
  count: number;
}

const named = (
  key: AddedKey,
  items: ReadonlyArray<{ name: string }>,
  unseen = 0
): AddedGroup => ({
  key,
  names: items.map((i) => i.name),
  count: items.length + unseen,
});
const present = (groups: AddedGroup[]) => groups.filter((g) => g.count > 0);
/**
 * What the extension brought, proved by who installed it. An item matched by
 * its name alone is listed on its own (`matchedByName`): switching off leaves
 * it as it is, because it may be the person's own.
 */
const brought = <T extends { matchedByName?: true }>(items: T[]): T[] =>
  items.filter((i) => !i.matchedByName);

const shown = (adds: Adds): AddedGroup[] => [
  named("types", adds.types),
  named("views", brought(adds.views), adds.unseen.views),
];
const placed = (adds: Adds): AddedGroup[] => [
  { key: "homeBlocks", names: [], count: adds.homeBlocks },
  { key: "sidebarItems", names: [], count: adds.sidebarItems },
  { key: "actionButtons", names: [], count: adds.actionButtons },
];

/** Everything it adds, empty groups left out. */
export function addedGroups(adds: Adds): AddedGroup[] {
  return present([
    ...shown(adds),
    named("processes", brought(adds.processes), adds.unseen.processes),
    named("automations", brought(adds.automations), adds.unseen.automations),
    ...placed(adds),
  ]);
}

/**
 * What switching it off does: hides, pauses, finds already stopped, and what
 * the reader's access does not name (so whether it runs now is not known).
 */
export function switchOffEffect(adds: Adds): {
  hides: AddedGroup[];
  pauses: AddedGroup[];
  idle: AddedGroup[];
  unseen: AddedGroup[];
} {
  const run = (willPause: boolean) =>
    present([
      named(
        "processes",
        brought(adds.processes).filter((p) => p.willPause === willPause)
      ),
      named(
        "automations",
        brought(adds.automations).filter((a) => a.willPause === willPause)
      ),
    ]);
  return {
    hides: present([...shown(adds), ...placed(adds)]),
    pauses: run(true),
    idle: run(false),
    unseen: present([
      named("processes", [], adds.unseen.processes),
      named("automations", [], adds.unseen.automations),
    ]),
  };
}

/** The items the pod matched by their name only: listed, and left as they are. */
export function matchedByName(adds: Adds): string[] {
  return [...adds.views, ...adds.processes, ...adds.automations]
    .filter((i) => i.matchedByName)
    .map((i) => i.name);
}

/** What the answer's `message` does not already say: nothing is dropped. */
export function answerNotes(
  answer: Pick<SwitchAnswer, "message" | "warnings" | "skipped">
): string[] {
  return [...answer.warnings, ...answer.skipped].filter(
    (line) => !answer.message.includes(line)
  );
}
