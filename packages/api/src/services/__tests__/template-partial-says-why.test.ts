/**
 * A `partial` template apply records WHY each item did not land, and health
 * says it.
 *
 * Founder pod, 27 Oct 2026: the CRM row read `partial` with failures
 * ["capabilities:unipile-linkedin", "capabilities:nango-google",
 * "automations:LinkedIn conversation ingest"], and every door served "part of
 * crm did not apply. Run `synap templates update crm` to retry." The reason
 * each item gave was dropped by the finisher (`notLanded` kept `<layer>:<name>`
 * only), so no one could tell a crash from a key nobody had given, and the
 * advice (retry) could not help the second.
 *
 * Pinned here, through the real finisher, the real state merge and the real
 * sentence: each line keeps its reason; items that wait on the person go to
 * `needsSetup`; the sentence names them and says "set it up", never "retry",
 * when nothing else is left; a converged apply clears both.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  patch: null as Record<string, unknown> | null,
  current: null as unknown,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  return {
    ...actual,
    getDb: async () => ({}),
    // The ONE writer: decide against no current record, keep what it writes.
    writeTemplateState: vi.fn(
      async (_db: unknown, _ws: string, patch: unknown) => {
        h.patch =
          typeof patch === "function"
            ? (patch as (c: unknown) => Record<string, unknown>)(h.current)
            : (patch as Record<string, unknown>);
        return { at: "2026-10-27T18:00:00.000Z" };
      }
    ),
  };
});

import {
  mergeTemplateState,
  withPack,
  type TemplateState,
  type TemplateStatePatch,
} from "@synap/database";
import { finishTemplateApply } from "../template-apply-finisher.js";
import { templateApplyWarning } from "../template-health.js";
import { isFinishedHere } from "../template-apply/given-version.js";
import {
  SetupRequiredError,
  setupNeedOf,
} from "../proposals/setup-required-error.js";
import {
  approvalLeftBy,
  setupLeftBy,
  waitsForSetup,
} from "../template-apply/waits-for-setup.js";

const WS = "11111111-1111-4111-8111-111111111111";
const USER = "33333333-3333-4333-8333-333333333333";

/** The CRM bag of 27 Oct, as the applier now reports it. */
const SETUP_ONLY = {
  capabilities: [
    { key: "apify", status: "created", created: true },
    {
      key: "unipile-linkedin",
      status: "error",
      message: "Needs setup: Unipile v2 API key.",
      needsSetup: true,
    },
    {
      key: "nango-google",
      status: "error",
      message: "Needs setup: connect google.",
      needsSetup: true,
    },
  ],
  automations: [
    {
      name: "LinkedIn conversation ingest",
      status: "error",
      message: "Waits on unipile-linkedin: Needs setup: Unipile v2 API key.",
      needsSetup: true,
    },
  ],
};

async function finish(post: Record<string, unknown>) {
  const result = await finishTemplateApply({
    workspaceId: WS,
    userId: USER,
    built: false,
    pendingVersionStamp: "h-new",
    post,
  });
  const settings = {
    template: mergeTemplateState(
      { slug: "crm", version: "h-old", state: "active", at: "t" },
      h.patch as TemplateStatePatch,
      "2026-10-27T18:00:00.000Z"
    ),
  };
  return { result, settings };
}

beforeEach(() => {
  h.patch = null;
  h.current = null;
});

describe("an extension: is setup all that is left?", () => {
  const extension = async (
    post: Record<string, unknown>,
    more: object = {}
  ) => {
    h.current = {
      slug: "crm",
      version: "h-old",
      state: "active",
      at: "t",
      packs: [{ slug: "ext", version: null, installedAt: "t", started: true }],
    };
    await finishTemplateApply({
      workspaceId: WS,
      userId: USER,
      built: false,
      overlay: true,
      overlaySlug: "ext",
      pendingPack: { slug: "ext", version: "h-new" },
      post,
      ...more,
    });
    return mergeTemplateState(
      h.current as TemplateState,
      h.patch as TemplateStatePatch,
      "t1"
    );
  };

  it("yes: the version it brought is kept beside what waits, until another apply starts", async () => {
    const state = await extension(SETUP_ONLY);
    expect(state.packs?.[0]?.version).toBeNull();
    expect(waitsForSetup(state, "ext")).toEqual({
      version: "h-new",
      lines: [
        expect.stringContaining("Unipile v2 API key"),
        expect.stringContaining("connect google"),
        expect.stringContaining("Waits on unipile-linkedin"),
      ],
      // As the person says it, and what several things wait on said once.
      needs: ["Unipile v2 API key", "Google"],
      accounts: [
        { key: "unipile-linkedin", need: "Unipile v2 API key" },
        { key: "nango-google", need: "Google" },
      ],
    });
    // Something else that needs it finds it there, and leaves it alone.
    expect(isFinishedHere(state, "ext")).toBe(true);
    const again = {
      ...state,
      packs: withPack(state.packs, { slug: "ext", started: true }, "t2"),
    };
    expect(again.packs[0]?.notAdded?.items).toHaveLength(3);
    expect(waitsForSetup(again, "ext")).toBeNull();
  });

  it.each([
    [
      "a part failed",
      {
        capabilities: [
          ...SETUP_ONLY.capabilities,
          { key: "broken", status: "error", message: "boom." },
        ],
      },
      {},
    ],
    ["a choice waits too", SETUP_ONLY, { choicesWaiting: ["a new name"] }],
    [
      "a proposal waits too",
      {
        ...SETUP_ONLY,
        playbooks: [{ name: "P", status: "proposed", proposalId: "p1" }],
      },
      {},
    ],
  ])("no: %s", async (_what, post, more) => {
    expect(waitsForSetup(await extension(post, more), "ext")).toBeNull();
  });
});

describe("what an install just left waiting", () => {
  it("setup only: each need once, in the person's words", () => {
    expect(setupLeftBy(SETUP_ONLY)).toEqual(["Unipile v2 API key", "Google"]);
  });
  it("nothing when a part failed, or nothing is missing", () => {
    expect(
      setupLeftBy({
        ...SETUP_ONLY,
        playbooks: [{ name: "P", status: "error", message: "boom" }],
      })
    ).toEqual([]);
    expect(setupLeftBy({ cells: [{ key: "a", status: "created" }] })).toEqual(
      []
    );
    expect(setupLeftBy(undefined)).toEqual([]);
  });
});

it("an approval that waits beside the setup is said too, and hides neither", () => {
  const both = { ...SETUP_ONLY, playbooks: [{ status: "proposed" }] };
  expect(setupLeftBy(both)).toEqual(["Unipile v2 API key", "Google"]);
  expect(approvalLeftBy(both)).toBe(true);
  expect(approvalLeftBy(SETUP_ONLY)).toBe(false);
});

describe("what a recorded setup sentence asks for", () => {
  const missing = { failureClass: "missing_field" as const };
  const account = { failureClass: "no_connection" as const };
  it.each([
    [{ ...missing, labels: ["Apify API token"] }, "Apify API token"],
    [
      { ...missing, labels: ["Cal.com API key", "Host"] },
      "Cal.com API key, Host",
    ],
    [{ ...account, connection: { provider: "google" } }, "Google"],
    [
      {
        ...account,
        connection: { provider: "google", state: "expired" as const },
      },
      "Google",
    ],
    [
      {
        ...missing,
        message:
          "Needs setup: Apify API token points at a vault reference that is not valid.",
      },
      "Apify API token",
    ],
    [missing, null],
  ])("%j", (input, need) => {
    expect(setupNeedOf(new SetupRequiredError(input).message)).toBe(need);
  });
});

describe("a partial apply records each item's reason", () => {
  it("setup left only: recorded under needsSetup, and health says set it up", async () => {
    const { result, settings } = await finish(SETUP_ONLY);
    expect(result.state).toBe("partial");
    expect(result.versionStamped).toBe(false);
    expect(h.patch).toMatchObject({
      state: "partial",
      failures: null,
      needsSetup: [
        "capabilities:unipile-linkedin: Needs setup: Unipile v2 API key.",
        "capabilities:nango-google: Needs setup: connect google.",
        "automations:LinkedIn conversation ingest: Waits on unipile-linkedin: Needs setup: Unipile v2 API key.",
      ],
    });
    expect(templateApplyWarning("crm", settings, [])).toBe(
      "Not finished: part of crm waits on your setup (capabilities:unipile-linkedin: Needs setup: Unipile v2 API key; capabilities:nango-google: Needs setup: connect google; automations:LinkedIn conversation ingest: Waits on unipile-linkedin: Needs setup: Unipile v2 API key). Set it up, then finish it: /open/update/crm (or run `synap templates update crm`)."
    );
  });

  it("a real error keeps its reason, and the sentence says retry", async () => {
    const { settings } = await finish({
      capabilities: [
        ...SETUP_ONLY.capabilities,
        { key: "broken", status: "error", message: "boom." },
      ],
    });
    expect(h.patch).toMatchObject({
      failures: ["capabilities:broken: boom."],
    });
    expect(templateApplyWarning("crm", settings, [])).toBe(
      "Not finished: part of crm did not apply (capabilities:broken: boom; capabilities:unipile-linkedin: Needs setup: Unipile v2 API key; capabilities:nango-google: Needs setup: connect google). Run `synap templates update crm` to retry."
    );
  });

  it("a long list is cut after three reasons", () => {
    const settings = {
      template: {
        slug: "crm",
        version: null,
        state: "partial",
        at: "t",
        failures: ["a: 1", "b: 2", "c: 3", "d: 4", "e: 5"],
      },
    };
    expect(templateApplyWarning("crm", settings, [])).toBe(
      "Not finished: part of crm did not apply (a: 1; b: 2; c: 3; and 2 more). Run `synap templates update crm` to retry."
    );
  });

  it("the next converged apply clears the record", async () => {
    const { settings } = await finish(SETUP_ONLY);
    const after = mergeTemplateState(
      settings.template,
      { state: "active", version: "h-new" },
      "2026-10-27T19:00:00.000Z"
    );
    expect(after.needsSetup).toBeUndefined();
    expect(after.failures).toBeUndefined();
  });
});
