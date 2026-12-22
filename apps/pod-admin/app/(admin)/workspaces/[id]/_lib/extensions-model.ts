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

/**
 * One sort of thing an extension adds. `count` may exceed `names` (a home
 * block has no name; a name the reader may not see): the rest is said as a
 * number, never dropped.
 */
export interface AddedGroup {
  key: keyof Adds;
  names: string[];
  count: number;
}

const named = (
  key: keyof Adds,
  items: ReadonlyArray<{ name: string }>
): AddedGroup => ({
  key,
  names: items.map((i) => i.name),
  count: items.length,
});
const present = (groups: AddedGroup[]) => groups.filter((g) => g.count > 0);

const shown = (adds: Adds): AddedGroup[] => [
  named("types", adds.types),
  named("views", adds.views),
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
    named("processes", adds.processes),
    named("automations", adds.automations),
    ...placed(adds),
  ]);
}

/** What switching it off does: hides, pauses, and finds already stopped. */
export function switchOffEffect(adds: Adds): {
  hides: AddedGroup[];
  pauses: AddedGroup[];
  idle: AddedGroup[];
} {
  const run = (willPause: boolean) =>
    present([
      named(
        "processes",
        adds.processes.filter((p) => p.willPause === willPause)
      ),
      named(
        "automations",
        adds.automations.filter((a) => a.willPause === willPause)
      ),
    ]);
  return {
    hides: present([...shown(adds), ...placed(adds)]),
    pauses: run(true),
    idle: run(false),
  };
}

/** The items the pod matched by their name only, not by who installed them. */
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
