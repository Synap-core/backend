/**
 * A kind's "Default view" section (the kind's own page): each read says what
 * it is, never the other. Reading is a skeleton; a failed read says so with
 * Try again; a kind Synap's default draws is an invitation to choose a cell;
 * a chosen look names its two cells (each a door to the cell's page) with the
 * one move, "Change its look…"; a change waiting for review shows its request
 * and no second change; a role (no row) draws nothing.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  rows: [] as unknown[],
  isLoading: false,
  isError: false,
  states: new Map<string, unknown>(),
}));

vi.mock("../../../../../lib/trpc", () => ({ trpc: {} }));
vi.mock("./use-kind-looks", () => ({
  useKindLookRows: () => ({
    rows: h.rows,
    profiles: {
      isLoading: h.isLoading,
      isError: h.isError,
      refetch: () => {},
    },
    retryPages: () => {},
  }),
}));
vi.mock("./use-look-write", () => ({
  useLookStates: () => h.states,
  useLookWrite: () => ({ send: () => {}, isPending: false }),
}));
vi.mock("./kind-looks-tab", () => ({
  LookThumb: () => <div data-thumb="" />,
}));
vi.mock("./use-it-for", () => ({
  UseItForSheet: () => <div data-sheet="" />,
  useItForTitle: () => "Change how Account looks",
}));

import { en as rows } from "../../../components/copy";
import { en } from "./copy";
import { DefaultViewSection } from "./default-view-section";
import type { KindLookRow, PartLook } from "./kind-looks-model";

const part = (
  name: string,
  cellKey: string | null,
  chosen: "pod" | "builtIn"
): PartLook => ({
  name,
  source: chosen === "pod" ? "pod" : "default",
  chosenBy: chosen,
  cellKey,
});
const CHOSEN: KindLookRow = {
  slug: "account",
  name: "Account",
  workspaceId: null,
  look: {
    card: part("Account KPI card", "generated:account-kpi", "pod"),
    detail: part("Synap default", null, "builtIn"),
  },
  chosenBy: "pod",
};
const DEFAULT: KindLookRow = {
  ...CHOSEN,
  look: {
    card: part("Synap default", null, "builtIn"),
    detail: part("Synap default", null, "builtIn"),
  },
  chosenBy: "builtIn",
};
// The markup escapes an apostrophe (&#x27;): compare against the words.
const draw = () =>
  renderToStaticMarkup(<DefaultViewSection slug="account" />).replace(
    /&#x27;/g,
    "'"
  );

beforeEach(() => {
  h.rows = [];
  h.isLoading = false;
  h.isError = false;
  h.states = new Map();
});

describe("the Default view section of a kind's page", () => {
  it("names the two cells of a chosen look, each a door, with the one move", () => {
    h.rows = [CHOSEN];
    const out = draw();
    expect(out).toContain(en["dv.title"]);
    expect(out).toContain(
      'href="/building-blocks/cells/generated%3Aaccount-kpi"'
    );
    expect(out).toContain("Account KPI card");
    expect(out).toContain(en["use.open.kind"]);
    expect(out).not.toContain(en["dv.default"]);
  });

  it("invites to choose a cell when Synap's default draws the kind", () => {
    h.rows = [DEFAULT];
    const out = draw();
    expect(out).toContain(en["dv.default"]);
    expect(out).toContain(en["use.open.kind"]);
  });

  it("says a failed read with Try again, never an empty section", () => {
    h.isError = true;
    const out = draw();
    expect(out).toContain(en["row.failed"]);
    expect(out).toContain(rows.retry);
    expect(out).not.toContain(en["use.open.kind"]);
    h.isError = false;
    h.rows = [{ ...CHOSEN, look: "failed" }];
    expect(draw()).toContain(en["row.failed"]);
  });

  it("reads as a skeleton while the look is not read yet", () => {
    h.rows = [{ ...CHOSEN, look: null }];
    const out = draw();
    expect(out).toContain(en["dv.title"]);
    expect(out).not.toContain(en["use.open.kind"]);
    expect(out).not.toContain(en["row.failed"]);
  });

  it("shows a change waiting for review with its request, and no second change", () => {
    h.rows = [CHOSEN];
    h.states = new Map([["account", { kind: "proposed", proposalId: "p-1" }]]);
    const out = draw();
    expect(out).toContain(en["state.sentForReview"]);
    expect(out).toContain(en["action.openRequest"]);
    expect(out).toContain("focus=p-1");
    expect(out).not.toContain(en["use.open.kind"]);
  });

  it("draws nothing for a kind with no look row (a role)", () => {
    h.rows = [];
    expect(draw()).toBe("");
  });
});
