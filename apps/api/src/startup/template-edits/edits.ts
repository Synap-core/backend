/**
 * THE LIST: what a person changes in a space, which must survive a pod start
 * and an accepted update. One row = one edit. Add a row, no code.
 *
 * `edit` is one of the operations of `harness.ts` (`EDITS`). What must hold is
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
    red: { start: START, update: STATES },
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
    red: { start: START, update: STATES },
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
    red: { start: START, update: STATES },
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
    red: { start: START, update: STATES },
  },
  {
    template: "crm",
    edit: { do: "removeBoard", board: "Deals list" },
    red: { start: START, update: REMOVED },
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
    red: { update: OWN },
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
    red: { start: ROLES, update: ROLES },
  },
  {
    template: "crm",
    edit: { do: "deleteField", kind: "campaign", field: "campaign-color" },
    red: { start: FIELDS, update: FIELDS },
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
    red: { start: START, update: STATES },
  },
  {
    template: "content-os",
    edit: {
      do: "removeState",
      kind: "post",
      field: "post-status",
      state: "Scripted",
    },
    red: { start: START, update: STATES },
  },
  {
    template: "content-os",
    edit: { do: "removeMenuItem", item: "Pillars" },
    red: { start: START, update: REMOVED },
  },
  {
    template: "content-os",
    edit: { do: "removeHomeBlock", shows: "Content Calendar" },
    red: { start: START, update: REMOVED },
  },
  {
    template: "content-os",
    edit: { do: "deleteField", kind: "post", field: "post-sponsor" },
    red: { start: FIELDS, update: FIELDS },
  },
  {
    template: "content-os",
    edit: { do: "removeBoard", board: "Render Jobs" },
    red: { start: START, update: REMOVED },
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
    red: { update: OWN },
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

/**
 * The whole space, beyond the rows: what a start may add, and who may read.
 * One mark per template that breaks it, removed the same way.
 */
export interface WholeSpaceRed {
  /** The first install, before any edit, says it finished. */
  installFinishes?: string;
  updateFinishes?: string;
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
