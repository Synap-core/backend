/**
 * THE LIST: what a person changes in a space, which must survive a pod start
 * and an accepted update. One row = one edit. Add a row, no code.
 *
 * `edit` is one of the operations of `harness.ts` (`Edit`). What must hold is
 * always the same: what the operation SEES after the edit is what it sees
 * after the start, and after the update accepted with nothing ticked.
 *
 * `red` names what will make the row pass, per moment. A marked row MUST be
 * red: the day it turns green the test fails until the mark is removed, so
 * this list stays the true list of what is still lost.
 *
 * The rows are the "Ten edits" tables of the trial (pod document
 * 6d4d65d6-22c5-4cf9-8057-ec989784b88e).
 */
import type { Edit } from "./harness.js";

export interface EditRow {
  /** The template's slug. */
  template: string;
  edit: Edit;
  red?: { start?: string; update?: string };
}

/** Lane K's plan (pod document 3327941b-9aa2-4500-84ba-06666307ba91). */
const STATES = "PR 7 (states)";
const REMOVED = "PR 7 (removed things)";
const FIELDS = "PR 0 and PR 4 (deleted fields)";
const START = "PR 4 (a start adds only types and fields)";
const OWN = "PR 5 (a person's own playbook)";
const AUTOMATION = "PR 6 (edited automations)";
const ROLES = "#2540";
/** An automation is made before the playbook it runs. */
const INSTALL_ORDER = "#2545 (install order)";

/** What each kind of edit waits for today. A row's own `red` replaces it. */
const RED: Partial<Record<Edit["do"], EditRow["red"]>> = {
  relabelState: { start: START, update: STATES },
  addState: { start: START, update: STATES },
  editState: { start: START, update: STATES },
  removeState: { start: START, update: STATES },
  removeBoard: { start: START, update: REMOVED },
  removeHomeBlock: { start: START, update: REMOVED },
  removeMenuItem: { start: START, update: REMOVED },
  deleteField: { start: FIELDS, update: FIELDS },
  takeRoleAway: { start: ROLES, update: ROLES },
  // A playbook that starts by itself waits for the update, whole.
  ownPlaybook: { update: OWN },
};
export const redOf = (row: EditRow): NonNullable<EditRow["red"]> =>
  row.red ?? RED[row.edit.do] ?? {};

export const ROWS: EditRow[] = [
  // ── Clients ───────────────────────────────────────────────────────────────
  {
    template: "crm",
    edit: {
      do: "relabelState",
      kind: "deal",
      field: "commercialStage",
      state: "proposed",
      to: "Devis envoyé",
    },
  },
  {
    template: "crm",
    edit: {
      do: "addState",
      kind: "deal",
      field: "commercialStage",
      state: "waiting-signature",
      label: "Waiting for signature",
      category: "active",
      before: "won",
    },
  },
  {
    template: "crm",
    edit: {
      do: "editState",
      kind: "deal",
      field: "commercialStage",
      state: "negotiating",
      set: { category: "open" },
    },
  },
  {
    template: "crm",
    edit: {
      do: "editState",
      kind: "deal",
      field: "commercialStage",
      state: "won",
      set: { color: "green" },
    },
  },
  {
    template: "crm",
    edit: { do: "removeBoard", board: "Deals list" },
  },
  {
    template: "crm",
    edit: { do: "renameBoard", board: "Pipeline", to: "Mes affaires" },
  },
  {
    template: "crm",
    edit: {
      do: "editPlaybook",
      playbook: "Draft a first message",
      set: {
        goalTemplate:
          "Write three lines, no more. Never use exclamation marks.",
      },
    },
  },
  {
    template: "crm",
    edit: { do: "ownPlaybook", playbook: "Win a deal" },
  },
  {
    template: "crm",
    edit: { do: "ownPlaybook", playbook: "Open a way in" },
    red: { start: OWN, update: OWN },
  },
  {
    template: "crm",
    edit: {
      do: "editAutomation",
      automation: "A lead signs: it becomes a client",
      set: { description: "Also tell the accountant." },
    },
    red: { update: AUTOMATION },
  },
  {
    template: "crm",
    edit: { do: "renameSpace", to: "Prospection" },
  },
  {
    template: "crm",
    edit: { do: "archivePlaybook", playbook: "CRM Hygiene" },
  },
  {
    template: "crm",
    edit: { do: "setWhoSees", to: "pod_visible" },
  },
  {
    template: "crm",
    edit: { do: "takeRoleAway", role: "partner" },
  },
  {
    template: "crm",
    edit: { do: "deleteField", kind: "campaign", field: "campaign-color" },
  },

  // ── Content ───────────────────────────────────────────────────────────────
  {
    template: "content-os",
    edit: {
      do: "relabelState",
      kind: "post",
      field: "post-status",
      state: "Review",
      to: "À valider",
    },
  },
  {
    template: "content-os",
    edit: {
      do: "removeState",
      kind: "post",
      field: "post-status",
      state: "Scripted",
    },
  },
  {
    template: "content-os",
    edit: { do: "removeMenuItem", item: "Pillars" },
  },
  {
    template: "content-os",
    edit: { do: "removeHomeBlock", shows: "Content Calendar" },
  },
  {
    template: "content-os",
    edit: { do: "deleteField", kind: "post", field: "post-sponsor" },
  },
  {
    template: "content-os",
    edit: { do: "removeBoard", board: "Render Jobs" },
  },
  {
    template: "content-os",
    edit: {
      do: "editAutomation",
      automation: "Weekly content production",
      set: { status: "active", triggerConfig: { expression: "0 8 * * 5" } },
    },
    red: { update: AUTOMATION },
  },
  {
    template: "content-os",
    edit: {
      do: "editPlaybook",
      playbook: "Produce Content",
      set: { goalTemplate: "Write it with me, line by line." },
    },
  },
  {
    template: "content-os",
    edit: {
      do: "addField",
      kind: "post",
      field: "client-name",
      label: "Client",
    },
  },
  {
    template: "content-os",
    edit: { do: "ownPlaybook", playbook: "Plan Next Content" },
  },
  {
    template: "content-os",
    edit: { do: "renameSpace", to: "Mon studio" },
  },
  {
    template: "content-os",
    edit: { do: "setWhoSees", to: "private" },
  },
  {
    template: "content-os",
    edit: { do: "deleteType", kind: "idea" },
  },
];

/** Client work, Money, Brand. */
export const ROWS_WORK: EditRow[] = [
  {
    template: "operations",
    edit: {
      do: "relabelState",
      kind: "engagement",
      field: "engagement-status",
      state: "proposed",
      to: "Devis",
    },
  },
  {
    template: "operations",
    edit: { do: "renameType", kind: "engagement", to: "Chantier" },
  },
  {
    template: "operations",
    edit: { do: "removeHomeBlock", shows: "Contracts" },
  },
  {
    template: "operations",
    edit: {
      do: "editHomeBlock",
      shows: "Deliverables",
      set: { pos: { x: 0, y: 0, w: 12, h: 6 } },
    },
  },
  {
    template: "operations",
    edit: {
      do: "editAutomation",
      automation: "Daily client briefing",
      set: { status: "paused" },
    },
    red: {},
  },
  {
    template: "operations",
    edit: {
      do: "editAutomation",
      automation: "Pick up handed-off clients",
      set: { description: "Also greet them in French." },
    },
    red: { update: AUTOMATION },
  },
  {
    template: "operations",
    edit: { do: "ownPlaybook", playbook: "Write the weekly client update" },
  },
  { template: "operations", edit: { do: "removeBoard", board: "Estimates" } },
  {
    template: "operations",
    edit: {
      do: "deleteField",
      kind: "engagement",
      field: "engagement-billing-mode",
    },
  },
  {
    template: "operations",
    edit: {
      do: "editPlaybook",
      playbook: "Onboard a client",
      set: { goalTemplate: "Call them first, then write." },
    },
  },
  {
    template: "finance",
    edit: {
      do: "relabelState",
      kind: "invoice",
      field: "status",
      state: "overdue",
      to: "En retard",
    },
  },
  {
    template: "finance",
    edit: {
      do: "addState",
      kind: "invoice",
      field: "status",
      state: "disputed",
      label: "Disputed",
      category: "active",
      before: "paid",
    },
  },
  {
    template: "finance",
    edit: {
      do: "removeState",
      kind: "expense",
      field: "status",
      state: "reimbursed",
    },
  },
  {
    template: "finance",
    edit: {
      do: "editPlaybook",
      playbook: "Bill a client",
      set: { goalTemplate: "Remind them politely, twice." },
    },
  },
  {
    template: "finance",
    edit: { do: "archivePlaybook", playbook: "Bill a recurring fee" },
  },
  {
    template: "finance",
    edit: { do: "removeBoard", board: "Budget vs Actual" },
  },
  {
    template: "finance",
    edit: { do: "deleteField", kind: "revenue-stream", field: "arr" },
  },
  {
    template: "finance",
    edit: { do: "ownPlaybook", playbook: "Get paid on time" },
    red: { start: OWN, update: OWN },
  },
  { template: "finance", edit: { do: "renameSpace", to: "Compta" } },
  {
    template: "brand-library",
    edit: {
      do: "relabelState",
      kind: "brand-asset",
      field: "asset-status",
      state: "deprecated",
      to: "Retiré",
    },
  },
  {
    template: "brand-library",
    edit: {
      do: "addState",
      kind: "brand-color",
      field: "color-status",
      state: "to-test",
      label: "To test",
      category: "open",
      before: "approved",
    },
  },
  {
    template: "brand-library",
    edit: { do: "removeBoard", board: "Components" },
  },
  { template: "brand-library", edit: { do: "removeMenuItem", item: "Tokens" } },
  {
    template: "brand-library",
    edit: { do: "deleteField", kind: "brand-color", field: "color-pantone" },
  },
  {
    template: "brand-library",
    edit: {
      do: "editPlaybook",
      playbook: "Write the brand voice",
      set: { goalTemplate: "Listen to how I talk first." },
    },
  },
  {
    template: "brand-library",
    edit: {
      do: "renameField",
      kind: "brand-color",
      field: "color-usage",
      to: "Quand l'utiliser",
    },
  },
  {
    template: "brand-library",
    edit: { do: "ownPlaybook", playbook: "Make a brand asset" },
    red: { start: OWN, update: OWN },
  },
];

/** Market, Strategy, Business Model, Notes, Meetings. */
export const ROWS_THINK: EditRow[] = [
  {
    template: "ecosystem",
    edit: {
      do: "relabelState",
      kind: "competitor",
      field: "status",
      state: "active-threat",
      to: "À surveiller de près",
    },
  },
  { template: "ecosystem", edit: { do: "removeHomeBlock", shows: "Trends" } },
  { template: "ecosystem", edit: { do: "removeBoard", board: "Events" } },
  {
    template: "ecosystem",
    edit: { do: "deleteField", kind: "market-segment", field: "som" },
  },
  {
    template: "ecosystem",
    edit: {
      do: "addField",
      kind: "competitor",
      field: "shops",
      label: "Number of shops",
    },
  },
  {
    template: "ecosystem",
    edit: {
      do: "editPlaybook",
      playbook: "Research Competitor",
      set: { goalTemplate: "Look only at their prices." },
    },
  },
  {
    template: "ecosystem",
    edit: { do: "archivePlaybook", playbook: "Discover Competitors" },
  },
  {
    template: "ecosystem",
    edit: { do: "ownPlaybook", playbook: "Know our market" },
    red: { start: OWN, update: OWN },
  },
  {
    template: "foundation",
    edit: {
      do: "relabelState",
      kind: "offer",
      field: "offer-status",
      state: "active",
      to: "En vente",
    },
  },
  { template: "foundation", edit: { do: "deleteType", kind: "non-goal" } },
  {
    template: "foundation",
    edit: { do: "deleteField", kind: "client", field: "driveLink" },
  },
  {
    template: "foundation",
    edit: { do: "removeBoard", board: "Strategy Map" },
  },
  {
    template: "foundation",
    edit: { do: "ownPlaybook", playbook: "Write the positioning" },
  },
  { template: "foundation", edit: { do: "renameSpace", to: "Cap 2027" } },
  {
    template: "business-model",
    edit: {
      do: "relabelState",
      kind: "question",
      field: "questionStatus",
      state: "abandoned",
      to: "Sans objet",
    },
  },
  {
    template: "business-model",
    edit: {
      do: "addState",
      kind: "question",
      field: "questionStatus",
      state: "waiting-accountant",
      label: "Waiting for the accountant",
      category: "active",
      before: "answered",
    },
  },
  {
    template: "business-model",
    edit: {
      do: "renameRecord",
      title:
        "Porteur — what does the founder bring that cannot be hired, and what does the venture require of them personally?",
      to: "What do I bring that nobody else can?",
    },
  },
  {
    template: "business-model",
    edit: {
      do: "deleteRecord",
      title:
        "Value proposition — for whom is this indispensable, and what do they stop doing once they have it?",
    },
  },
  {
    template: "business-model",
    edit: { do: "removeBoard", board: "Unverified Conventions" },
  },
  {
    template: "business-model",
    edit: { do: "deleteField", kind: "projection", field: "breakEvenUnits" },
  },
  {
    template: "business-model",
    edit: {
      do: "editPlaybook",
      playbook: "Business Model (GRP)",
      set: { goalTemplate: "Go one question a week." },
    },
  },
  {
    template: "business-model",
    edit: { do: "archivePlaybook", playbook: "GRP Deprecation Check" },
  },
  {
    template: "business-model",
    edit: { do: "ownPlaybook", playbook: "Answer a business model question" },
  },
  {
    template: "life-os",
    edit: {
      do: "relabelState",
      kind: "idea",
      field: "status",
      state: "raw",
      to: "Brute",
    },
  },
  { template: "life-os", edit: { do: "removeHomeBlock", shows: "calendar" } },
  {
    template: "life-os",
    edit: {
      do: "editHomeBlock",
      shows: "random-highlight",
      set: { config: { title: "Au hasard" } },
    },
  },
  { template: "life-os", edit: { do: "deleteType", kind: "podcast" } },
  {
    template: "life-os",
    edit: { do: "deleteField", kind: "book", field: "isbn" },
  },
  { template: "life-os", edit: { do: "removeMenuItem", item: "Quotes" } },
  {
    template: "life-os",
    edit: { do: "renameBoard", board: "Notes Board", to: "Mon tri" },
  },
  { template: "life-os", edit: { do: "renameSpace", to: "Jardin" } },
  {
    template: "meetings-knowledge",
    edit: {
      do: "relabelState",
      kind: "meeting",
      field: "status",
      state: "processed",
      to: "Traité",
    },
  },
  {
    template: "meetings-knowledge",
    edit: {
      do: "addState",
      kind: "meeting",
      field: "status",
      state: "cancelled",
      label: "Cancelled",
      category: "lost",
    },
  },
  {
    template: "meetings-knowledge",
    edit: { do: "removeHomeBlock", shows: "Action Items" },
  },
  {
    template: "meetings-knowledge",
    edit: { do: "removeBoard", board: "Needs Processing" },
  },
  {
    template: "meetings-knowledge",
    edit: {
      do: "editPlaybook",
      playbook: "Import & Summarize Meeting",
      set: { goalTemplate: "A summary, and no task." },
    },
  },
  {
    template: "meetings-knowledge",
    edit: { do: "deleteField", kind: "meeting", field: "platform" },
  },
  {
    template: "meetings-knowledge",
    edit: { do: "renameSpace", to: "Rendez-vous" },
  },
];

/** Software, Research and its extension (the new versions are lane M1's). */
export const ROWS_BUILD: EditRow[] = [
  {
    template: "builder-workspace",
    edit: {
      do: "relabelState",
      kind: "change",
      field: "changeStatus",
      state: "ready",
      to: "Prêt",
    },
  },
  {
    template: "builder-workspace",
    edit: {
      do: "addState",
      kind: "issue",
      field: "issueStatus",
      state: "waiting-user",
      label: "Waiting for the user",
      category: "active",
      before: "fixed",
    },
  },
  {
    template: "builder-workspace",
    edit: { do: "removeBoard", board: "Provider Costs" },
  },
  {
    template: "builder-workspace",
    edit: { do: "renameBoard", board: "Story Board", to: "Mes histoires" },
  },
  {
    template: "builder-workspace",
    edit: { do: "removeMenuItem", item: "Incidents" },
  },
  {
    template: "builder-workspace",
    edit: { do: "removeHomeBlock", shows: "Task Board" },
  },
  {
    template: "builder-workspace",
    edit: { do: "deleteField", kind: "devplane_package", field: "healthGrade" },
  },
  {
    template: "builder-workspace",
    edit: { do: "deleteType", kind: "devplane_cron" },
  },
  {
    template: "builder-workspace",
    edit: {
      do: "editPlaybook",
      playbook: "Fix a bug",
      set: { goalTemplate: "Reproduce it on my machine first." },
    },
  },
  {
    template: "builder-workspace",
    edit: { do: "ownPlaybook", playbook: "Ship a feature" },
    red: { start: OWN, update: OWN },
  },
  {
    template: "builder-workspace",
    edit: {
      do: "editAutomation",
      automation: "A pull request moves its change",
      set: { description: "Not for the docs." },
    },
    red: { update: AUTOMATION },
  },
  {
    template: "builder-workspace",
    edit: {
      do: "editAutomation",
      automation: "Green required checks make a change ready",
      set: { status: "paused" },
    },
    red: {},
  },
  { template: "builder-workspace", edit: { do: "renameSpace", to: "Atelier" } },
  {
    template: "research-base",
    edit: {
      do: "relabelState",
      kind: "hypothesis",
      field: "stance",
      state: "contested",
      to: "Discutée",
    },
  },
  {
    template: "research-base",
    edit: { do: "removeBoard", board: "Research Log" },
  },
  {
    template: "research-base",
    edit: { do: "removeHomeBlock", shows: "Open Questions" },
  },
  {
    template: "research-base",
    edit: { do: "removeMenuItem", item: "Sources" },
  },
  {
    template: "research-base",
    edit: { do: "deleteField", kind: "source", field: "whyRejected" },
  },
  {
    template: "research-base",
    edit: {
      do: "addField",
      kind: "source",
      field: "pages-read",
      label: "Pages read",
    },
  },
  {
    template: "research-base",
    edit: {
      do: "editPlaybook",
      playbook: "Research a Question",
      set: { goalTemplate: "Three sources, no more." },
    },
  },
  {
    template: "research-base",
    edit: { do: "ownPlaybook", playbook: "Decide a question" },
    red: { start: OWN, update: OWN },
  },
  { template: "research-base", edit: { do: "renameSpace", to: "Enquêtes" } },
  {
    template: "research-decision",
    edit: { do: "removeBoard", board: "Decisions" },
  },
  {
    template: "research-decision",
    edit: { do: "deleteField", kind: "decision", field: "alternatives" },
  },
  {
    template: "research-decision",
    edit: { do: "ownPlaybook", playbook: "Decide" },
    red: { start: OWN, update: OWN },
  },
];

/** One light edit each: the new names stay offered, and every box is empty. */
export const ROWS_UNTICKED: EditRow[] = [
  {
    template: "operations",
    edit: { do: "removeBoard", board: "Estimates" },
  },
  {
    template: "content-os",
    edit: { do: "removeBoard", board: "Render Jobs" },
  },
];

/** Each stops the update of its whole space, so it plays on another pod. */
export const ROWS_APART: EditRow[] = [
  {
    template: "content-os",
    // A board of the template shows this type, and was deleted with it.
    edit: { do: "deleteType", kind: "render-job" },
  },
  {
    template: "content-os",
    edit: { do: "removeBoard", board: "Render Jobs" },
  },
];

/** Edits found missing once all the others held. */
export const ROWS_MORE: EditRow[] = [
  {
    template: "brand-library",
    edit: {
      do: "clearState",
      kind: "brand-color",
      field: "color-status",
      state: "deprecated",
      clear: ["tone"],
    },
  },
  {
    template: "brand-library",
    edit: {
      do: "clearState",
      kind: "brand-reference",
      field: "reference-status",
      state: "archived",
      clear: ["category"],
    },
  },
  {
    template: "content-os",
    edit: {
      do: "clearState",
      kind: "idea",
      field: "idea-status",
      state: "Dropped",
      clear: ["tone"],
    },
  },
  {
    template: "brand-library",
    edit: { do: "clearType", kind: "brand-color", clear: "description" },
  },
  {
    template: "brand-library",
    edit: { do: "clearType", kind: "brand-asset", clear: "presentation" },
  },
  {
    // The new version starts it as a draft.
    template: "foundation",
    edit: { do: "clearStart", kind: "narrative", field: "status" },
  },
  {
    // The new version makes this field the type's path, at the same start.
    template: "foundation",
    edit: { do: "clearStart", kind: "offer", field: "offer-status" },
  },
  {
    template: "builder-workspace",
    edit: { do: "clearStart", kind: "ui-design", field: "design-status" },
  },
  {
    template: "foundation",
    edit: { do: "clearTarget", kind: "offer", field: "offer-audience" },
  },
  {
    template: "crm",
    edit: { do: "clearRequired", kind: "deal", field: "title" },
  },
  {
    // Its path goes with its status: nothing else in the app takes it away.
    template: "brand-library",
    edit: { do: "deleteField", kind: "brand-font", field: "font-status" },
  },
  {
    // The new version names "Engagement" so.
    template: "operations",
    edit: { do: "ownType", slug: "job", name: "Job" },
  },
  {
    // The new version names "App" so.
    template: "builder-workspace",
    edit: { do: "ownType", slug: "software", name: "Software" },
  },
];

/** Things that run by themselves, and a new version that changes their hour. */
export const ROWS_HOURS: EditRow[] = [
  {
    template: "operations",
    edit: { do: "pauseAutomation", automation: "Daily client briefing" },
  },
  {
    template: "operations",
    edit: { do: "archiveAutomation", automation: "Pick up handed-off clients" },
  },
  {
    template: "content-os",
    edit: { do: "deleteAutomation", automation: "Weekly content production" },
  },
  {
    template: "content-os",
    edit: { do: "pauseSchedule", playbook: "Plan Next Content" },
  },
  {
    template: "finance",
    edit: { do: "pauseSchedule", playbook: "Bill a recurring fee" },
  },
  { template: "crm", edit: { do: "pauseSchedule", playbook: "CRM Hygiene" } },
  {
    template: "crm",
    edit: {
      do: "pauseAutomation",
      automation: "A lead signs: it becomes a client",
    },
  },
];

/**
 * The whole space, beyond the rows: what a start may add, and who may read.
 * One mark per template that breaks it, removed the same way.
 */
export interface WholeSpaceRed {
  /** The first install, before any edit, says it finished. */
  installFinishes?: string;
  updateFinishes?: string;
  /** The new version offers new names: leaving them empty must be tried. */
  offersNames?: true;
  /** The new version on a new pod: installed whole, at once. */
  newInstallFinishes?: string;
  /** All that nobody had edited reads as the new version says. */
  updateBringsAll?: string;
  startAddsOnlyTypesAndFields?: string;
  accessNeverWider?: string;
}
export const WHOLE_SPACE_RED: Record<string, WholeSpaceRed> = {
  crm: { startAddsOnlyTypesAndFields: START, accessNeverWider: ROLES },
  "content-os": {
    installFinishes: INSTALL_ORDER,
    startAddsOnlyTypesAndFields: START,
  },
};

export const WHOLE_SPACE_RED_APART: Record<string, WholeSpaceRed> = {
  "content-os": {
    installFinishes: INSTALL_ORDER,
    updateFinishes: "#2544 (a board whose type was deleted)",
    startAddsOnlyTypesAndFields: START,
  },
};

export const WHOLE_SPACE_RED_UNTICKED: Record<string, WholeSpaceRed> = {
  operations: { startAddsOnlyTypesAndFields: START, offersNames: true },
  "content-os": {
    installFinishes: INSTALL_ORDER,
    newInstallFinishes: INSTALL_ORDER,
    startAddsOnlyTypesAndFields: START,
    offersNames: true,
  },
};
const START_ONLY = { startAddsOnlyTypesAndFields: START };
export const WHOLE_SPACE_RED_WORK: Record<string, WholeSpaceRed> = {
  operations: START_ONLY,
  finance: START_ONLY,
  "brand-library": START_ONLY,
};
export const WHOLE_SPACE_RED_THINK: Record<string, WholeSpaceRed> = {
  ecosystem: START_ONLY,
  foundation: START_ONLY,
  "business-model": START_ONLY,
  "life-os": START_ONLY,
  "meetings-knowledge": START_ONLY,
};
export const WHOLE_SPACE_RED_BUILD: Record<string, WholeSpaceRed> = {
  "builder-workspace": START_ONLY,
  "research-base": START_ONLY,
  "research-decision": START_ONLY,
};
