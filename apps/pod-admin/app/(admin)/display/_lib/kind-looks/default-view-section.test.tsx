/**
 * A kind's "Default view" section (the kind's own page): each read says what
 * it is, never the other. Reading is a skeleton; a failed read says so with
 * Try again; a kind Synap's default draws is an invitation to choose a cell;
 * a chosen look names its two cells (each a door to the cell's page) with the
 * one move, "Change its default view…"; a change waiting for review shows its request
 * and no second change; a role (no row) draws nothing.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  /** The answer of `profiles.kindLooks`; undefined = still reading. */
  looks: undefined as unknown,
  isError: false,
  states: new Map<string, unknown>(),
  kindLooksCalls: [] as unknown[],
  listCalls: 0,
}));

vi.mock("../../../../../lib/trpc", () => ({
  trpc: {
    profiles: {
      kindLooks: {
        useQuery: (input: unknown) => {
          h.kindLooksCalls.push(input);
          return {
            isError: h.isError,
            data: h.looks === undefined ? undefined : { looks: h.looks },
            refetch: () => {},
          };
        },
      },
      list: {
        useQuery: () => {
          h.listCalls += 1;
          return { data: undefined };
        },
      },
    },
    widgetDefinitions: {
      listMeta: {
        useQuery: () => ({
          data: [
            { typeKey: "generated:account-kpi", name: "Account KPI card" },
          ],
        }),
      },
    },
  },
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
import type { ProfileLike } from "./kind-looks-model";

const PROFILE: ProfileLike = {
  id: "p-1",
  slug: "account",
  displayName: "Account",
  workspaceId: null,
  profileKind: "kind",
};
const CHOSEN = [
  {
    profileSlug: "account",
    status: "ok",
    card: {
      ref: { kind: "cell", cellKey: "generated:account-kpi" },
      source: "pod",
    },
    detail: { ref: null, source: "default" },
  },
];
const DEFAULT = [
  {
    profileSlug: "account",
    status: "ok",
    card: { ref: null, source: "default" },
    detail: { ref: null, source: "default" },
  },
];
// The markup escapes an apostrophe (&#x27;): compare against the words.
const draw = (profile: ProfileLike = PROFILE) =>
  renderToStaticMarkup(<DefaultViewSection profile={profile} />).replace(
    /&#x27;/g,
    "'"
  );

beforeEach(() => {
  h.looks = undefined;
  h.isError = false;
  h.states = new Map();
  h.kindLooksCalls = [];
  h.listCalls = 0;
});

describe("the Default view section of a kind's page", () => {
  it("names the two cells of a chosen look, each a door, with the one move", () => {
    h.looks = CHOSEN;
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
    h.looks = DEFAULT;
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
    h.looks = [{ profileSlug: "account", status: "failed" }];
    expect(draw()).toContain(en["row.failed"]);
  });

  it("reads as a skeleton while the look is not read yet", () => {
    const out = draw();
    expect(out).toContain(en["dv.title"]);
    expect(out).not.toContain(en["use.open.kind"]);
    expect(out).not.toContain(en["row.failed"]);
  });

  it("shows a change waiting for review with its request, and no second change", () => {
    h.looks = CHOSEN;
    h.states = new Map([["account", { kind: "proposed", proposalId: "p-1" }]]);
    const out = draw();
    expect(out).toContain(en["state.sentForReview"]);
    expect(out).toContain(en["action.openRequest"]);
    expect(out).toContain("focus=p-1");
    expect(out).not.toContain(en["use.open.kind"]);
  });

  it("reads only its own kind, never the whole pod's kinds or looks", () => {
    h.looks = CHOSEN;
    draw();
    expect(h.kindLooksCalls).toEqual([
      { profileSlugs: ["account"], workspaceId: null },
    ]);
    expect(h.listCalls).toBe(0);
  });

  it("draws nothing for a kind with no look row (a role)", () => {
    expect(draw({ ...PROFILE, profileKind: "role" })).toBe("");
  });
});
