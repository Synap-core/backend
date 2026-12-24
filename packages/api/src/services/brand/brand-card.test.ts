/**
 * The brand card (`brand-card.ts`): built from the brand door's own renders
 * of the rows `resolveBrand` chose, only for a project's own brand, under
 * 600 characters, never bytes.
 *
 * The kit rows below are the Synap brand as the pod held it on 4 Dec 2026
 * (project d4b84ad8): dark ground #26211C, light #f0e8d6, primary #c28a4a
 * (light #a86e2e), Fraunces + Geist, the v1 sonic logo on the devbox. Only
 * `resolveBrand`, the library read, the session read and the agent focus are
 * stubbed; `exportResolvedBrandKit` is the real one.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  resolution: null as unknown,
  kitSource: [] as Array<Record<string, unknown>>,
  resolveThrows: null as Error | null,
  resolveHangs: false,
  resolveCalls: [] as Array<Record<string, unknown>>,
  libraries: [] as Array<{ id: string }>,
  libraryCalls: [] as Array<Record<string, unknown>>,
  sessionRows: [] as Array<{ projectId: string | null }>,
  sessionReads: 0,
  focus: null as string | null,
}));

vi.mock("@synap/database", async (orig) => {
  const actual = await orig<Record<string, unknown>>();
  const chain = {
    from: () => chain,
    where: () => chain,
    limit: async () => {
      h.sessionReads++;
      return h.sessionRows;
    },
  };
  return { ...actual, db: { select: () => chain } };
});

vi.mock("./brand-kit-service.js", async (orig) => ({
  ...(await orig<typeof import("./brand-kit-service.js")>()),
  resolveBrand: async (args: Record<string, unknown>) => {
    h.resolveCalls.push(args);
    if (h.resolveThrows) throw h.resolveThrows;
    if (h.resolveHangs) await new Promise(() => {});
    return { resolution: h.resolution, kitSource: h.kitSource };
  },
}));

vi.mock("../libraries/read.js", () => ({
  readLibraries: async (args: Record<string, unknown>) => {
    h.libraryCalls.push(args);
    return h.libraries;
  },
}));

vi.mock("../agent-identity-service.js", () => ({
  getAgentFocusProjectId: async () => h.focus,
}));

import {
  BRAND_CARD_MAX_CHARS,
  BRAND_CARD_UNAVAILABLE,
  SONIC_POINTER,
  brandCardFor,
  buildBrandCard,
  readOrientBrand,
} from "./brand-card.js";

const USER = "11111111-1111-4111-8111-111111111111";
const PROJECT = "d4b84ad8-6fbe-4c09-9cee-5715be1637d9";
const OTHER_PROJECT = "33333333-3333-4333-8333-333333333333";
const SESSION = "44444444-4444-4444-8444-444444444444";
const IDENTITY = "c2f04ae4-4bee-4909-9138-8a3c8ba1c2e3";
const SPACE = "f001a1a7-56d1-4734-8b9a-cbbe9c28bb01";

const STING =
  "devbox:/data/media-library/sfx/ocular/Felt/Designed Weighted Pings/A/DSGNMisc_WEIGHTED-Designed Weighted Piano Octave Ping A 04_Ocular_Felt.wav";
const RESOLVE =
  "devbox:/data/media-library/sfx/ocular/Felt/Natural Piano Pings Chords/Minor/MUSCKeyd_NATURAL CHORD-Minor Piano Chord Amin 03_Ocular_Felt.wav";

const mode = (dark: string, light: string) => ({
  $type: "color",
  $value: dark,
  $extensions: { "com.synap.modes": { light } },
});

const dtcg = (sonic: Record<string, unknown>) => ({
  surface: { background: mode("#26211C", "#f0e8d6") },
  brand: { primary: mode("#c28a4a", "#a86e2e") },
  font: {
    "font-heading": {
      $type: "fontFamily",
      $value: ["Fraunces", "Georgia", "serif"],
    },
    "font-body": {
      $type: "fontFamily",
      $value: ["Geist", "system-ui", "sans-serif"],
    },
  },
  sound: { "sonic-logo": sonic },
});

const SONIC = {
  sting: { $type: "string", $value: STING },
  resolve: { $type: "string", $value: RESOLVE },
};

const synapKit = (sonic: Record<string, unknown> = SONIC) => [
  {
    profileSlug: "brand-identity",
    title: "Synap",
    properties: { "brand-status": "active" },
  },
  {
    profileSlug: "brand-color",
    title: "Synap Ground (dark)",
    properties: { "color-role": "background", "color-hex": "#26211C" },
  },
  {
    profileSlug: "brand-color",
    title: "Synap Ochre (primary)",
    properties: { "color-role": "primary", "color-hex": "#C28A4A" },
  },
  {
    profileSlug: "brand-font",
    title: "Fraunces",
    properties: { "font-role": "heading", "font-family": "Fraunces" },
  },
  {
    profileSlug: "brand-font",
    title: "Geist",
    properties: { "font-role": "body", "font-family": "Geist" },
  },
  {
    profileSlug: "brand-token-set",
    title: "Synap tokens",
    properties: { "token-json": JSON.stringify(dtcg(sonic)) },
  },
];

const SYNAP_CARD = [
  "Brand: Synap",
  "Grounds: dark #26211C, light #f0e8d6. Primary: #c28a4a (light #a86e2e)",
  "Fonts: heading Fraunces, body Geist",
  `Sonic logo: sting ${STING} · resolve ${RESOLVE}`,
  `More: kit formats json|css|frame-md|od-design-system|dtcg|synap-css|css-shadcn; brand + asset library (search_library): ${IDENTITY}`,
].join("\n");

const resolvedFor = (projectId: string | null, resolvedVia = "project") => ({
  ok: true,
  brandWorkspaceId: SPACE,
  brandIdentityId: IDENTITY,
  projectId,
  resolvedVia,
});

beforeEach(() => {
  h.resolution = resolvedFor(PROJECT);
  h.kitSource = synapKit();
  h.resolveThrows = null;
  h.resolveHangs = false;
  h.resolveCalls.length = 0;
  h.libraries = [{ id: IDENTITY }];
  h.libraryCalls.length = 0;
  h.sessionRows = [];
  h.sessionReads = 0;
  h.focus = null;
});

describe("buildBrandCard", () => {
  it("renders the Synap card from the kit door's json, synap-css and dtcg", () => {
    const card = buildBrandCard({
      kitSource: synapKit() as never,
      brandIdentityId: IDENTITY,
      assetLibraryId: IDENTITY,
    });
    expect(card).toBe(SYNAP_CARD);
    expect(card!.length).toBeLessThanOrEqual(BRAND_CARD_MAX_CHARS);
  });

  it("names a separate asset library apart from the brand entity", () => {
    const lib = "55555555-5555-4555-8555-555555555555";
    const card = buildBrandCard({
      kitSource: synapKit() as never,
      brandIdentityId: IDENTITY,
      assetLibraryId: lib,
    })!;
    expect(card.split("\n").at(-1)).toMatch(
      new RegExp(
        `asset library \\(search_library\\): ${lib}; brand: ${IDENTITY}$`
      )
    );
  });

  it("falls back to the kit's colour rows when the brand has no token set", () => {
    const card = buildBrandCard({
      kitSource: synapKit().filter(
        (r) => r.profileSlug !== "brand-token-set"
      ) as never,
      brandIdentityId: IDENTITY,
    })!;
    expect(card).toContain("Grounds: #26211c. Primary: #c28a4a");
    expect(card).toContain("Fonts: heading Fraunces, body Geist");
    expect(card).not.toContain("Sonic logo");
    expect(card.split("\n").at(-1)).toMatch(
      new RegExp(`; brand: ${IDENTITY}$`)
    );
  });

  it("over the cap, the sonic line becomes a pointer to the kit's dtcg", () => {
    const long = (n: number) => `devbox:/data/${"x".repeat(n)}.wav`;
    const card = buildBrandCard({
      kitSource: synapKit({
        sting: { $value: long(250) },
        resolve: { $value: long(250) },
      }) as never,
      brandIdentityId: IDENTITY,
      assetLibraryId: IDENTITY,
    })!;
    expect(card.length).toBeLessThanOrEqual(BRAND_CARD_MAX_CHARS);
    expect(card).toContain(SONIC_POINTER);
    expect(card).not.toContain("xxxx");
    expect(card).toContain("Brand: Synap");
  });

  it("holds the cap whatever the kit holds", () => {
    const kit = synapKit().map((r) =>
      r.profileSlug === "brand-identity"
        ? { ...r, title: "N".repeat(5_000) }
        : r
    );
    const card = buildBrandCard({
      kitSource: kit as never,
      brandIdentityId: IDENTITY,
      assetLibraryId: "66666666-6666-4666-8666-666666666666",
    })!;
    expect(card.length).toBeLessThanOrEqual(BRAND_CARD_MAX_CHARS);
  });

  it("never renders bytes: a data URI or an over-long value is not a path", () => {
    const card = buildBrandCard({
      kitSource: synapKit({
        sting: { $value: "data:audio/wav;base64,UklGRiQAAABXQVZF" },
        resolve: { $value: RESOLVE },
      }) as never,
      brandIdentityId: IDENTITY,
    })!;
    expect(card).not.toContain("base64");
    expect(card).toContain(`Sonic logo: resolve ${RESOLVE}`);
  });

  it("a kit with nothing to say gives no card", () => {
    expect(
      buildBrandCard({ kitSource: [], brandIdentityId: IDENTITY })
    ).toBeNull();
  });
});

describe("brandCardFor (the door's `card`)", () => {
  it("is the project's card, with the library read for the brand entity", async () => {
    const card = await brandCardFor({
      userId: USER,
      resolution: resolvedFor(PROJECT) as never,
      kitSource: synapKit() as never,
    });
    expect(card).toBe(SYNAP_CARD);
    expect(h.libraryCalls).toEqual([
      { userId: USER, ids: [IDENTITY], itemKinds: ["brand-asset"] },
    ]);
  });

  it.each(["default-flag", "only-brand"])(
    "a brand not resolved for a project (%s) gives no card",
    async (via) => {
      expect(
        await brandCardFor({
          userId: USER,
          resolution: resolvedFor(null, via) as never,
          kitSource: synapKit() as never,
        })
      ).toBeNull();
    }
  );

  it("no brand gives no card", async () => {
    expect(
      await brandCardFor({
        userId: USER,
        resolution: {
          ok: false,
          reason: "no-brand-for-project",
          message: "m",
          brandWorkspaceId: SPACE,
          projectId: PROJECT,
        },
        kitSource: [],
      })
    ).toBeNull();
  });
});

describe("readOrientBrand (orient's `brand`)", () => {
  it("is the card of orient's projectId", async () => {
    expect(await readOrientBrand({ userId: USER, projectId: PROJECT })).toEqual(
      { projectId: PROJECT, from: "orient", card: SYNAP_CARD }
    );
    expect(h.resolveCalls).toEqual([{ userId: USER, projectId: PROJECT }]);
    expect(h.sessionReads).toBe(0);
  });

  it("else the session's project, else the agent's project focus", async () => {
    h.sessionRows = [{ projectId: PROJECT }];
    h.focus = OTHER_PROJECT;
    expect(
      await readOrientBrand({
        userId: USER,
        sessionId: SESSION,
        agentUserId: "agent-1",
      })
    ).toMatchObject({ projectId: PROJECT, from: "session" });

    h.sessionRows = [];
    h.resolution = resolvedFor(OTHER_PROJECT);
    expect(
      await readOrientBrand({
        userId: USER,
        sessionId: SESSION,
        agentUserId: "agent-1",
      })
    ).toMatchObject({ projectId: OTHER_PROJECT, from: "focus" });
  });

  it("no project gives no block, and never reads a brand", async () => {
    expect(
      await readOrientBrand({ userId: USER, agentUserId: "agent-1" })
    ).toBeUndefined();
    expect(h.resolveCalls).toEqual([]);
  });

  it("a project with no brand of its own gives no block", async () => {
    h.resolution = {
      ok: false,
      reason: "no-brand-for-project",
      message: "m",
      brandWorkspaceId: SPACE,
      projectId: PROJECT,
    };
    expect(
      await readOrientBrand({ userId: USER, projectId: PROJECT })
    ).toBeUndefined();
  });

  it("a failed read says unavailable, never no brand", async () => {
    h.resolveThrows = new Error("db down");
    expect(await readOrientBrand({ userId: USER, projectId: PROJECT })).toEqual(
      { projectId: PROJECT, unavailable: BRAND_CARD_UNAVAILABLE }
    );
  });

  it("a slow read says unavailable instead of stalling orient", async () => {
    h.resolveHangs = true;
    expect(
      await readOrientBrand({ userId: USER, projectId: PROJECT, timeoutMs: 10 })
    ).toEqual({ projectId: PROJECT, unavailable: BRAND_CARD_UNAVAILABLE });
  });
});
