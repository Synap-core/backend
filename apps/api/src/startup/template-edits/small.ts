/**
 * The small run of 25 December 2026: what the counting run did not show.
 * No marks: on this software every edit must be kept (`red: {}`).
 */
import { ROWS, ROWS_THINK, type EditRow } from "./edits.js";

const kept = (template: string, edit: EditRow["edit"]): EditRow => ({
  template,
  edit,
  red: {},
});
const unmarked = (row: EditRow): EditRow => ({ ...row, red: {} });

/** Introductions (on Clients) and Communication (on Brand). */
export const ROWS_LAYERS: EditRow[] = [
  kept("networking", {
    do: "relabelState",
    kind: "need",
    field: "needStatus",
    state: "matching",
    to: "On cherche",
  }),
  kept("networking", {
    do: "addField",
    kind: "intro",
    field: "met-where",
    label: "Where they met",
  }),
  kept("networking", { do: "removeBoard", board: "Providers" }),
  kept("networking", { do: "renameBoard", board: "Needs", to: "Besoins" }),
  kept("networking", {
    do: "deleteField",
    kind: "intro",
    field: "deadReason",
  }),
  kept("communication", {
    do: "relabelState",
    kind: "narrative",
    field: "status",
    state: "active",
    to: "En usage",
  }),
  kept("communication", {
    do: "addField",
    kind: "narrative",
    field: "told-by",
    label: "Told by",
  }),
  kept("communication", {
    do: "renameType",
    kind: "differentiator",
    to: "Notre plus",
  }),
];

export const ROWS_DESIGN: EditRow[] = [
  kept("design-system", {
    do: "editPlaybook",
    playbook: "Set up a design system",
    set: { goalTemplate: "Ask me for the address first." },
  }),
];

/**
 * Market, Strategy and Notes, whose person has no playbook of a new name and
 * kept the names of the spaces.
 */
export const ROWS_MARKET: EditRow[] = ROWS_THINK.filter(
  (r) =>
    ["ecosystem", "foundation", "life-os"].includes(r.template) &&
    r.edit.do !== "ownPlaybook" &&
    r.edit.do !== "renameSpace"
).map(unmarked);

/** Spaces that still have a name the template gave long ago. */
export const ROWS_OLD_NAMES: EditRow[] = [
  kept("ecosystem", { do: "renameSpace", to: "Ecosystem" }),
  kept("foundation", { do: "renameSpace", to: "Foundation" }),
  kept("builder-workspace", { do: "renameSpace", to: "Builder" }),
];

/** One edit per space, so that nothing else hides a name. */
export const ROWS_NAMES_TICKED: EditRow[] = [
  kept("operations", {
    do: "editPlaybook",
    playbook: "Onboard a client",
    set: { goalTemplate: "Call them first." },
  }),
  kept("crm", {
    do: "editPlaybook",
    playbook: "Draft a first message",
    set: { goalTemplate: "Three lines, no more." },
  }),
  kept("content-os", {
    do: "editPlaybook",
    playbook: "Produce Content",
    set: { goalTemplate: "One idea per post." },
  }),
  kept("builder-workspace", {
    do: "editPlaybook",
    playbook: "Fix a bug",
    set: { goalTemplate: "Write the failing test first." },
  }),
];

/** Clients and Content without what a person removed: "new" is then new. */
export const ROWS_AT_ONCE: EditRow[] = ROWS.filter(
  (r) =>
    !/^(remove|delete|takeRoleAway|archive|ownPlaybook|editAutomation)/.test(
      r.edit.do
    )
).map(unmarked);

/** The three spaces that close, with one edit each: nothing hides the setting. */
export const ROWS_CLOSED: EditRow[] = [
  kept("operations", {
    do: "editPlaybook",
    playbook: "Onboard a client",
    set: { goalTemplate: "Call them first." },
  }),
  kept("marketing-campaign", {
    do: "editPlaybook",
    playbook: "Run a campaign",
    set: { goalTemplate: "Ask me for the number first." },
  }),
  kept("meetings-knowledge", {
    do: "editPlaybook",
    playbook: "Import & Summarize Meeting",
    set: { goalTemplate: "Five lines, no more." },
  }),
  kept("crm", {
    do: "editPlaybook",
    playbook: "Draft a first message",
    set: { goalTemplate: "Three lines, no more." },
  }),
];
