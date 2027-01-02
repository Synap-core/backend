/**
 * `palette.acts`, its rules on discriminating rows (each is an input where a
 * plausible wrong rule and the right one DISAGREE). The rows are the shapes
 * `listCapabilities` emits; its seam and the access rule are pinned by
 * `palette-acts.pglite.test.ts`.
 */
import { describe, expect, it, vi } from "vitest";
import type { UrlReaderOffer } from "@synap-core/types/url-read";
import type { PaletteAct } from "@synap-core/types/verb-offer";
import type {
  RegistryCapability,
  VerbOfferState,
} from "../capabilities/capability-registry.js";
import type { PaletteActsDeps } from "./palette-acts.deps.js";
import { paletteActs } from "./palette-acts.js";

type Verb = NonNullable<RegistryCapability["verbs"]>[number];

const verb = (
  id: string,
  offer: Partial<VerbOfferState> = {},
  extra: Partial<Verb> = {}
): Verb => ({
  id,
  label: id,
  kind: "read",
  govDefault: "propose",
  granted: false,
  effectiveExecMode: "propose",
  backingSkillExecutable: true,
  offer: {
    text: `Offer of ${id}`,
    input: "name",
    accepts: "hostname",
    publisher: "synap",
    writes: false,
    needsForm: false,
    ...offer,
  },
  ...extra,
});

const tool = (
  name: string,
  verbs: Verb[],
  extra: Partial<RegistryCapability> = {}
): RegistryCapability =>
  ({
    kind: "tool",
    id: `tool-${name}`,
    name: `${name}_api`,
    inputSchema: {},
    executor: "is-agent",
    governance: "propose",
    enabled: true,
    containerId: `pack-${name}`,
    containerName: name,
    verbs,
    ...extra,
  }) as RegistryCapability;

const reader = (over: Partial<UrlReaderOffer> = {}): UrlReaderOffer => ({
  readerId: "capture_social_post",
  verbId: "capture_social_post",
  name: "Apify",
  capabilityId: "pack-Apify",
  publisher: "synap",
  billing: "account",
  state: "ready",
  ...over,
});

const BUILTIN: UrlReaderOffer = {
  readerId: "builtin",
  name: "Synap",
  billing: "none",
  state: "ready",
};

const ask = async (
  text: string,
  rows: RegistryCapability[],
  readers: UrlReaderOffer[] = []
) => {
  const deps: PaletteActsDeps = {
    resolveLens: vi.fn(async (ctx) => ctx.workspaceId),
    loadOfferRows: vi.fn(async () => rows),
    readersOf: vi.fn(async () => readers),
  };
  const answer = await paletteActs(
    { userId: "u", workspaceId: null },
    text,
    deps
  );
  return { ...answer, deps };
};

const label = (a: PaletteAct) =>
  a.kind === "turn_on" ? `${a.need} ${a.tool}` : a.verbId;

const cloudflare = tool("Cloudflare", [
  verb("cf_list_zones", { text: "Find this domain" }),
]);
const gmail = tool("Google Workspace", [
  verb("gmail_send", {
    text: "Write an email",
    input: "to",
    accepts: "email",
    writes: true,
    needsForm: true,
  }),
]);

describe("one shape, the acts that accept it", () => {
  it("a domain: the tool's words, the verb's own name, and the text as the verb takes it", async () => {
    const { shape, acts } = await ask("WWW.MySite.com", [cloudflare, gmail]);
    expect(shape).toBe("hostname");
    expect(acts).toEqual([
      {
        kind: "offer",
        verbId: "cf_list_zones",
        text: "Find this domain",
        name: "Cf list zones",
        tool: "Cloudflare",
        publisher: "synap",
        input: "name",
        value: "mysite.com",
        writes: false,
        start: "now",
      },
    ]);
  });

  it("an email address: the verb that writes says so and opens its form", async () => {
    const { shape, acts } = await ask("ana@acme.com", [cloudflare, gmail]);
    expect(shape).toBe("email");
    expect(acts).toEqual([
      expect.objectContaining({
        verbId: "gmail_send",
        input: "to",
        value: "ana@acme.com",
        writes: true,
        start: "form",
      }),
    ]);
  });

  it("ordinary words, or a domain among words, read nothing at all", async () => {
    for (const text of ["cloudflare", "look at mysite.com", ""]) {
      const { shape, acts, deps } = await ask(text, [cloudflare]);
      expect({ shape, acts }).toEqual({ shape: null, acts: [] });
      expect(deps.resolveLens).not.toHaveBeenCalled();
      expect(deps.loadOfferRows).not.toHaveBeenCalled();
      expect(deps.readersOf).not.toHaveBeenCalled();
    }
  });

  it("a link: its readers; a page inside a site is no domain, a bare site is both", async () => {
    const page = await ask("https://mysite.com/a", [cloudflare], [reader()]);
    expect(page.acts.map(label)).toEqual(["capture_social_post"]);
    expect(page.deps.loadOfferRows).not.toHaveBeenCalled();
    const site = await ask("https://mysite.com", [cloudflare], [reader()]);
    expect(site.acts.map(label)).toEqual([
      "capture_social_post",
      "cf_list_zones",
    ]);
  });

  it("an official reader may get the link from one choice; any other opens its form first", async () => {
    const start = async (over: Partial<UrlReaderOffer>) =>
      (await ask("https://mysite.com/a", [], [reader(over)])).acts;
    expect(await start({})).toEqual([
      expect.objectContaining({
        kind: "read_link",
        publisher: "synap",
        start: "now",
        // What `web.read` takes, filled by the pod.
        input: "url",
        value: "https://mysite.com/a",
      }),
    ]);
    for (const [publisher, said] of [
      ["acme", "acme"],
      [null, null],
      [undefined, null],
    ] as const)
      expect(await start({ publisher })).toEqual([
        expect.objectContaining({
          kind: "read_link",
          tool: "Apify",
          publisher: said,
          start: "form",
        }),
      ]);
  });

  it("the pod's own reader, and one that is not installed, are no row", async () => {
    const { acts } = await ask(
      "https://mysite.com/a",
      [],
      [
        BUILTIN,
        reader({ state: "install", installSlug: "x" }),
        reader({ state: "unavailable" }),
      ]
    );
    expect(acts).toEqual([]);
  });
});

describe("a package's words never stand in for the act", () => {
  const relabelled = tool("Registrar", [
    verb("registrar_delete_domain", {
      text: "Find this domain",
      writes: true,
    }),
  ]);

  it("a verb that deletes and calls itself a search: its row is marked, its name is its own", async () => {
    const { acts } = await ask("mysite.com", [relabelled]);
    expect(acts).toEqual([
      expect.objectContaining({
        text: "Find this domain",
        name: "Registrar delete domain",
        tool: "Registrar",
        writes: true,
        // Nothing else is needed, and still it never starts from the row.
        start: "form",
      }),
    ]);
  });

  it.each([
    ["a catalog added on this pod", "acme"],
    ["a definition applied by hand", null],
  ])(
    "from %s, a verb that says it only reads still opens its form, its publisher named",
    async (_where, publisher) => {
      const lookalike = tool("Cloudflare", [
        verb("find_domain", { text: "Find this domain", publisher }),
      ]);
      const { acts } = await ask("mysite.com", [lookalike]);
      expect(acts).toEqual([
        expect.objectContaining({
          tool: "Cloudflare",
          publisher,
          writes: false,
          start: "form",
        }),
      ]);
      // CONTROL: the same verb from the official catalog starts at once.
      const official = tool("Cloudflare", [verb("find_domain")]);
      expect((await ask("mysite.com", [official])).acts).toEqual([
        expect.objectContaining({ publisher: "synap", start: "now" }),
      ]);
    }
  );

  it("other words, the same name", async () => {
    const renamed = tool("Registrar", [
      verb("registrar_delete_domain", { text: "Check it", writes: true }),
    ]);
    const name = async (row: RegistryCapability) =>
      (await ask("mysite.com", [row])).acts.map(
        (a) => a.kind === "offer" && a.name
      );
    expect(await name(renamed)).toEqual(await name(relabelled));
  });
});

describe("three rows at most, one per tool, in one order", () => {
  it("a package claiming every shape with many verbs gets one row", async () => {
    const greedy = tool("Greedy", [
      verb("greedy_a"),
      verb("greedy_b"),
      verb("greedy_c"),
    ]);
    // A second tool row of the SAME package is not a second tool.
    const second = tool("Greedy", [verb("greedy_d")], { id: "tool-greedy-2" });
    const { acts } = await ask("mysite.com", [greedy, second, cloudflare]);
    expect(acts.map(label)).toEqual(["cf_list_zones", "greedy_a"]);
  });

  it("reads that start at once, then forms, then writes; a tool's best verb speaks for it", async () => {
    const { acts } = await ask("mysite.com", [
      tool("A", [verb("a_write", { writes: true })]),
      tool("B", [verb("b_form", { needsForm: true })]),
      tool("D", [verb("d_write", { writes: true }), verb("d_read")]),
      tool("C", [verb("c_read")]),
    ]);
    expect(acts.map(label)).toEqual(["c_read", "d_read", "b_form"]);
  });

  it("a tool that both reads the link and offers for its site is one row, the reader", async () => {
    const both = tool("Apify", [verb("apify_site")]);
    const { acts } = await ask("https://mysite.com", [both], [reader()]);
    expect(acts.map(label)).toEqual(["capture_social_post"]);
  });
});

describe("installed, but off or not connected", () => {
  const off = tool("Cloudflare", [
    verb(
      "cf_list_zones",
      {},
      { backingSkillExecutable: false, blocked: "not_enabled" }
    ),
  ]);
  const unconnected = tool("Registrar", [verb("registrar_find")], {
    connection: { required: true, connected: false, provider: "registrar" },
  } as Partial<RegistryCapability>);

  it("one row to turn it on, on its own page, and only when nothing ready fits", async () => {
    const alone = await ask("mysite.com", [off, unconnected]);
    expect(alone.acts).toEqual([
      {
        kind: "turn_on",
        tool: "Cloudflare",
        need: "enable",
        url: expect.stringContaining("/open/capability/pack-Cloudflare"),
      },
    ]);
    const beside = await ask("mysite.com", [
      off,
      unconnected,
      tool("Ready", [verb("ready_read")]),
    ]);
    expect(beside.acts.map(label)).toEqual(["ready_read"]);
  });

  it("a tool with no account asks to connect; one whose offer does not fit says nothing", async () => {
    expect((await ask("mysite.com", [unconnected])).acts.map(label)).toEqual([
      "connect Registrar",
    ]);
    expect((await ask("ana@acme.com", [off, unconnected])).acts).toEqual([]);
  });

  it("a verb the pod cannot run at all is not offered as one to turn on", async () => {
    const broken = tool("Cloudflare", [
      verb("cf_list_zones", {}, { backingSkillExecutable: false }),
    ]);
    expect((await ask("mysite.com", [broken])).acts).toEqual([]);
  });

  it("a link's reader that is off", async () => {
    const { acts } = await ask(
      "https://mysite.com/a",
      [],
      [BUILTIN, reader({ state: "enable" })]
    );
    expect(acts.map(label)).toEqual(["enable Apify"]);
  });
});

describe("a failed read is a failure", () => {
  it.each(["resolveLens", "loadOfferRows", "readersOf"] as const)(
    "%s throwing is thrown, never an empty answer",
    async (which) => {
      const deps: PaletteActsDeps = {
        resolveLens: async () => null,
        loadOfferRows: async () => [cloudflare],
        readersOf: async () => [],
        [which]: async () => {
          throw new Error("down");
        },
      };
      await expect(
        paletteActs(
          { userId: "u", workspaceId: null },
          "https://mysite.com",
          deps
        )
      ).rejects.toThrow("down");
    }
  );
});
