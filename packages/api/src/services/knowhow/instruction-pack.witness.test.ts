/**
 * WHAT EACH READER RECEIVES, word for word (contract "Le paquet de consignes :
 * le contrat"): one stored file per reader in `__fixtures__/witness/`, on
 * invented data (`input.json`). A line that appears or disappears fails here
 * with that line named, so a rule added or lost is seen in review.
 *
 * WHERE THE FILES COME FROM: never from the code under test, but from
 * `__fixtures__/witness/generate.mjs`, which runs other code over `input.json`:
 *   - `app-question`, `pod-chat`, `playbook-run`, `background-task`: the
 *     intelligence service's own loaders (`dynamic-skill-loader.ts`,
 *     `stored-personality.ts`, `skill-loader.ts` at 83868e70);
 *   - `connected-agent`, `coding-agent`: `standingBlockFor` of origin/main at
 *     bbf9f307, before the pack existed.
 * They change in the commit that means to change what a reader receives.
 *
 * NOT covered: the reads themselves, so an expired rule, which never leaves
 * the database (`agent-reach.pglite.test.ts`); what the
 * IS adds of its own (its role text, its tool-name table and its own guide
 * files, the usage tips, the context blocks, a channel's instructions, a
 * run's method); and an IS that changes after 83868e70, until it reads the
 * pack and holds these same files.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
// Team roles (0597) are not under test here (their fixture has no seats):
// a run for a person enters the key's grant only. Pinned elsewhere:
// person-grant-reads.pglite.test.ts, person-grant-read-coverage tripwire.
vi.mock("../../access/person-grant.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { runWithGrant } = await import("@synap/database");
  return {
    ...actual,
    runForPerson: (_person: unknown, grant: unknown, fn: () => unknown) =>
      runWithGrant(grant as never, fn),
  };
});
import type { KeyGrant } from "@synap/database";
import type { ReachAgentRow, readTurnInputs } from "./agent-reach.js";

type Inputs = Awaited<ReturnType<typeof readTurnInputs>>;
const h = vi.hoisted(() => ({
  agent: null as unknown,
  inputs: null as unknown,
  templates: [] as unknown[] | null,
  /** The person can read the space. */
  member: true,
}));

vi.mock("./agent-reach.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadAgent: async () => h.agent,
  readTurnInputs: async () => h.inputs,
}));

vi.mock("../../access/door.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  canRead: async () => h.member,
}));
vi.mock("../agent-templates/installed.js", () => ({
  loadInstalledAgentTemplates: async () => {
    if (!h.templates) throw new Error("not read");
    return h.templates;
  },
}));

import {
  connectedReaderOf,
  prepareInstructionPack,
  type InstructionPack,
  type PackAnswer,
  type PackReader,
} from "./instruction-pack.js";
import { REPLY_CAP_CHARS } from "../../routers/mcp/reply-cap-budget.js";
import {
  standingBlockFor,
  withoutPersonalityWords,
  type StandingBlock,
} from "./standing-delivery.js";

const DIR = join(
  fileURLToPath(new URL(".", import.meta.url)),
  "__fixtures__/witness"
);
const read = (file: string) => readFileSync(join(DIR, file), "utf8");

/** A long text is stored as `{text, times}`. */
const stored = JSON.parse(read("input.json"), (_key, v) =>
  v && typeof v === "object" && "times" in v ? v.text.repeat(v.times) : v
);
const ROWS: Inputs["rows"] = stored.rows;
const PERSON = "person-1";

const SYNAP_AI: ReachAgentRow = {
  id: "agent-house",
  name: "Synap AI",
  createdByUserId: PERSON,
  createdVia: "system",
  isPersonalAgent: true,
  agentType: "orchestrator",
};
const outside = (agentType: string): ReachAgentRow => ({
  id: "agent-1",
  name: "Outside",
  createdByUserId: PERSON,
  createdVia: "cli",
  isPersonalAgent: false,
  agentType,
});

const inputsWith = (over: Partial<Inputs> = {}): Inputs => ({
  rows: ROWS,
  spaceAlwaysSlugs: stored.spaceAlwaysSlugs,
  personality: null,
  unavailable: [],
  ...over,
});

/** A pack for Synap AI's turn, over the invented data. */
const turnPack = (
  reader: PackReader,
  inputs: Partial<Inputs> = {},
  over: Partial<Parameters<typeof prepareInstructionPack>[0]> = {}
) =>
  prepareInstructionPack({
    reader,
    agent: SYNAP_AI,
    agentType: stored.turnAgentType,
    workspaceId: stored.workspaceId,
    grant: null,
    keyPersonUserId: PERSON,
    readInputs: async () => inputsWith(inputs),
    teaching: stored.teaching,
    ...over,
  });

function packOf(answer: PackAnswer): InstructionPack {
  if (answer.status !== "prepared")
    throw new Error(`no pack: ${JSON.stringify(answer)}`);
  return answer.pack;
}

/**
 * What the service does with a pack, and all it does (contract, annex): keep
 * the guides of the tools it sends, admit their bodies smallest first under
 * the pack's budget, then write the sections in its own order.
 */
function asTheServiceSends(
  pack: InstructionPack,
  sentTools: readonly string[]
): string {
  const file = (g: { ref: string }) =>
    `baseline/${g.ref.slice("system/".length)}.md`;
  const kept = pack.guides.items.filter(
    (g) => g.tools.length === 0 || g.tools.some((t) => sentTools.includes(t))
  );
  const full = new Set<string>();
  let spent = 0;
  const size = (body: string) => Math.ceil(body.length / 4);
  for (const g of kept
    .filter((g) => g.body)
    .sort(
      (a, b) => size(a.body!) - size(b.body!) || file(a).localeCompare(file(b))
    )) {
    if (spent + size(g.body!) > pack.guides.bodiesBudgetTokens) continue;
    full.add(g.ref);
    spent += size(g.body!);
  }
  const groups = new Map<string, string[]>();
  for (const g of kept.filter((g) => !full.has(g.ref)))
    groups.set(g.group, [
      ...(groups.get(g.group) ?? []),
      `- \`${file(g)}\` — ${g.summary}`,
    ]);
  const guides = [
    kept
      .filter((g) => full.has(g.ref))
      .map((g) => g.body)
      .join("\n\n---\n\n"),
    groups.size > 0
      ? [
          "## AVAILABLE SKILLS (load on demand)",
          'These are NOT pre-loaded. When a task needs one, call `load_skill("<file>")`, ' +
            "then apply it. Opening a tool group with `discover_tools` lists the guides " +
            "of its tools.",
          ...[...groups].flatMap(([g, lines]) => [`\n**${g}**`, ...lines]),
        ].join("\n")
      : "",
  ].filter(Boolean);

  const said = (own: boolean) =>
    pack.sections
      .filter((s) => (s.key === "personality") === own)
      .map((s) => `\n\n${s.text}`)
      .join("");
  return (
    said(false) +
    (guides.length > 0
      ? "\n\n---\n## WORKSPACE SKILLS\n\nHow to use your workspace tools. Core skills are inlined below; the rest load on demand.\n\n" +
        guides.join("\n\n---\n\n")
      : "") +
    said(true) +
    (pack.moving
      ? `\n\n=== AFTER THE HISTORY: rewritten about once a minute ===\n\n${pack.moving}`
      : "") +
    "\n"
  );
}

type Served = Extract<StandingBlock, { status: "served" }>;

/** The block an agent that connects is handed, through its real delivery. */
async function blockFor(
  agentType: string,
  personality: Inputs["personality"]
): Promise<Served> {
  h.agent = outside(agentType);
  h.inputs = inputsWith({ personality });
  const block = await standingBlockFor({
    agentUserId: "agent-1",
    personUserId: PERSON,
    workspaceId: stored.workspaceId,
  });
  if (block?.status !== "served") throw new Error("not served");
  return block;
}

/** That block as its witness holds it: its rules one per line. */
async function asTheAgentIsServed(
  agentType: string,
  personality: Inputs["personality"]
): Promise<string> {
  const block = await blockFor(agentType, personality);
  const { text, ...rest } = block;
  return `${JSON.stringify(rest, null, 2)}\n\n=== text ===\n${text}\n`;
}

/** The lines gone (`-`) and new (`+`) between the witness and today. */
function lineChanges(witness: string, today: string): string[] {
  const count = (s: string) => {
    const m = new Map<string, number>();
    for (const l of s.split("\n")) m.set(l, (m.get(l) ?? 0) + 1);
    return m;
  };
  const [was, is] = [count(witness), count(today)];
  const more = (a: Map<string, number>, b: Map<string, number>, sign: string) =>
    [...a].flatMap(([l, n]) =>
      Array<string>(Math.max(0, n - (b.get(l) ?? 0))).fill(`${sign} ${l}`)
    );
  return [...more(was, is, "-"), ...more(is, was, "+")];
}

/** Every reader, by type: a new one does not compile without its witness. */
const RECEIVES: Record<PackReader, () => Promise<string>> = {
  "app-question": async () =>
    asTheServiceSends(packOf(await turnPack("app-question")), stored.sentTools),
  "pod-chat": async () =>
    asTheServiceSends(
      packOf(await turnPack("pod-chat", { personality: stored.personality })),
      stored.sentTools
    ),
  "playbook-run": async () =>
    asTheServiceSends(packOf(await turnPack("playbook-run")), stored.sentTools),
  "background-task": async () =>
    asTheServiceSends(
      packOf(await turnPack("background-task")),
      stored.sentTools
    ),
  "connected-agent": () => asTheAgentIsServed("hermes", null),
  "coding-agent": () => asTheAgentIsServed("claude-code", stored.personality),
};

beforeEach(() => {
  h.agent = null;
  h.inputs = null;
  h.templates = [];
  h.member = true;
});

describe("what each reader receives is its witness file", () => {
  for (const [reader, receives] of Object.entries(RECEIVES)) {
    it(reader, async () => {
      const [witness, today] = [read(`${reader}.txt`), await receives()];
      expect(witness.length).toBeGreaterThan(1_000);
      expect(
        lineChanges(witness, today),
        `${reader}.txt: lines gone (-) and new (+)`
      ).toEqual([]);
      expect(today).toBe(witness);
    });
  }

  it("a rule lost and a rule added are each named", async () => {
    const added = {
      ...ROWS.find((r) => r.id === "r-dates")!,
      id: "r-new",
      name: "Call before a visit",
      body: "Call before a visit.",
    };
    const rows = [...ROWS.filter((r) => r.id !== "r-dates"), added];
    const today = asTheServiceSends(
      packOf(await turnPack("app-question", { rows })),
      stored.sentTools
    );
    expect(lineChanges(read("app-question.txt"), today)).toEqual([
      "- - Never promise a delivery date.",
      "+ - Call before a visit.",
    ]);
  });

  it("a row is read against the type that answers, not the stored one", async () => {
    const only = (type: string) => ({
      rows: ROWS.map((r) =>
        r.id === "r-dates" ? { ...r, agentTypes: [type] } : r
      ),
    });
    // SYNAP_AI is stored `orchestrator`; nobody tells the pack more.
    const asStored = { agentType: undefined };
    const sent = async (type: string) =>
      packOf(await turnPack("pod-chat", only(type), asStored)).rules.some(
        (r) => r.id === "r-dates"
      );
    expect(await sent("meta")).toBe(true);
    expect(await sent("orchestrator")).toBe(false);
  });

  it("a guide follows the tools really sent, with the same pack", async () => {
    const pack = packOf(await turnPack("app-question"));
    const more = asTheServiceSends(pack, [
      ...stored.sentTools,
      "follow_source",
    ]);
    expect(lineChanges(read("app-question.txt"), more)).toContain(
      "+ - `baseline/synap/feeds.md` — Follow a source (its tool is not sent)."
    );
  });
});

describe("a rule kept for agents that write code", () => {
  const CODING = ["r-commits", "r-branches"];
  /** The same data once a person marked its two coding rules. */
  const marked = ROWS.map((r) =>
    CODING.includes(r.id) ? { ...r, agentTypes: ["coding-agent"] } : r
  );
  const sentTo = async (reader: PackReader, rows: Inputs["rows"]) => {
    const [agent, agentType] =
      reader === "coding-agent"
        ? [outside("codex"), undefined]
        : reader === "connected-agent"
          ? [outside("hermes"), undefined]
          : [SYNAP_AI, stored.turnAgentType];
    const pack = packOf(await turnPack(reader, { rows }, { agent, agentType }));
    return { sent: pack.rules.map((r) => r.id), pack };
  };

  it("reaches them, and nobody else: not in the rules, the index, nor the names left out", async () => {
    for (const reader of Object.keys(RECEIVES) as PackReader[]) {
      const { pack } = await sentTo(reader, marked);
      const all = JSON.stringify(pack);
      for (const id of CODING)
        expect(all.includes(id), `${reader} ${id}`).toBe(
          reader === "coding-agent"
        );
    }
  });

  it("the room it leaves goes to the rules for everyone", async () => {
    // The automation's row takes no room, so it is made an ordinary rule here:
    // the budget has to be short for a freed place to show.
    const tight = (rows: Inputs["rows"]) =>
      rows.map((r) =>
        r.id === "r-reaction"
          ? { ...r, metadata: { rule: { v: 1, intent: "x".repeat(3_840) } } }
          : r
      );
    const [before, after] = [
      await sentTo("app-question", tight(ROWS)),
      await sentTo("app-question", tight(marked)),
    ];
    expect(before.sent).toContain("r-commits");
    expect(before.sent).not.toContain("r-photos");
    expect(after.sent).not.toContain("r-commits");
    expect(after.sent).toContain("r-photos");
  });

  it("saying nothing is for everyone, as before", async () => {
    const [codes, other] = [
      await sentTo("coding-agent", ROWS),
      await sentTo("connected-agent", ROWS),
    ];
    expect(codes.sent).toEqual(other.sent);
  });

  it("who writes code: the program that holds the key; one we cannot tell keeps the rules", async () => {
    const reader = (type: string) => connectedReaderOf(outside(type));
    for (const type of ["claude-code", "codex", "cursor", "opencode"])
      expect(await reader(type), type).toBe("coding-agent");
    for (const type of ["hermes", "chatgpt", "claude-desktop"])
      expect(await reader(type), type).toBe("connected-agent");
    // A client that signed in by itself, Codex through the Synap account, an
    // own program: none is known, so none loses a rule.
    for (const type of ["claude-web-direct", "generic", "my-own-bot"])
      expect(await reader(type), type).toBe("coding-agent");
    // An installed template's alias is known.
    h.templates = [{ slug: "h", harness: "hermes", aliases: ["my-hermes"] }];
    expect(await reader("my-hermes")).toBe("connected-agent");
    // Templates that cannot be read: not known either.
    h.templates = null;
    expect(await reader("my-hermes")).toBe("coding-agent");
  });
});

describe("the version", () => {
  const versionFor = async (...args: Parameters<typeof turnPack>) =>
    packOf(await turnPack(...args)).version;
  const editing = (id: string, over: Record<string, unknown>) => ({
    rows: ROWS.map((r) => (r.id === id ? { ...r, ...over } : r)),
  });

  it("a caller that holds it is told `unchanged`; another is sent the pack", async () => {
    const version = (await versionFor("app-question"))!;
    expect(version).toMatch(/^[0-9a-f]{16}$/);
    expect(
      await turnPack("app-question", {}, { knownVersion: version })
    ).toEqual({ status: "unchanged", version });
    const other = await turnPack("app-question", {}, { knownVersion: "old" });
    expect(packOf(other).version).toBe(version);
  });

  it("moves with every input, and with who and what rights it was computed for", async () => {
    const grant = (workspaceId: string) =>
      ({
        scopes: [{ permissions: ["skill.read"], workspaceId }],
        clientId: null,
      }) as unknown as KeyGrant;
    const versions = [
      await versionFor("app-question"),
      await versionFor("pod-chat"),
      await versionFor("app-question", { personality: stored.personality }),
      await versionFor("app-question", { spaceAlwaysSlugs: [] }),
      await versionFor("app-question", editing("r-tone", { body: "Say tu." })),
      await versionFor(
        "app-question",
        editing("r-tone", { metadata: { strength: "must" } })
      ),
      // Not sent (its tool is not), yet part of the pack.
      await versionFor(
        "app-question",
        editing("g-feeds", { description: "Changed." })
      ),
      await versionFor("app-question", {}, { workspaceId: null }),
      await versionFor("app-question", {}, { grant: grant("a") }),
      await versionFor("app-question", {}, { grant: grant("b") }),
      await versionFor(
        "app-question",
        {},
        {
          agent: { ...SYNAP_AI, createdByUserId: "person-2" },
          keyPersonUserId: "person-2",
        }
      ),
    ];
    expect(new Set(versions).size).toBe(versions.length);
  });

  it("is the same for the same rights in another order", async () => {
    const [a, b] = [
      {
        permissions: ["skill.read", "entity.*.read"],
        workspaceIds: ["x", "y"],
      },
      { permissions: ["channel.read"], workspaceIds: null },
    ];
    const grant = (...scopes: unknown[]) =>
      ({ scopes, clientId: "synap-ai" }) as unknown as KeyGrant;
    const turned = {
      workspaceIds: ["y", "x"],
      permissions: ["entity.*.read", "skill.read"],
    };
    const version = (g: KeyGrant) =>
      versionFor("app-question", {}, { grant: g });
    expect(await version(grant(b, turned))).toBe(await version(grant(a, b)));
    expect(await version(grant(a))).not.toBe(await version(grant(a, b)));
  });

  it("does not move with the words rewritten every minute", async () => {
    const id = ROWS.find((r) => r.id.startsWith("generated:"))!.id;
    const later = packOf(
      await turnPack("app-question", editing(id, { body: "13 open quotes" }))
    );
    expect(later.moving).toContain("13 open quotes");
    expect(later.version).toBe(await versionFor("app-question"));
  });

  it("a pack missing a part has none: it is never kept", async () => {
    const pack = packOf(
      await turnPack("app-question", { unavailable: ["space-brief"] })
    );
    expect(pack.version).toBeNull();
    expect(pack.unavailable).toEqual(["space-brief"]);
  });

  it("a chosen personality no longer there: the rules stay, and it is said missing", async () => {
    const pack = packOf(
      await turnPack("pod-chat", { missingPersonality: "site-manager" })
    );
    expect(pack.unavailable).toEqual(["personality"]);
    expect(pack.version).toBeNull();
    expect(pack.rules.length).toBeGreaterThan(3);
  });

  it("a pack says the type and the space it is for", async () => {
    expect(packOf(await turnPack("pod-chat")).computedFor).toEqual({
      agentType: "meta",
      workspaceId: stored.workspaceId,
    });
  });
});

describe("refusals: said, never an empty pack", () => {
  it("a pack never goes to the other kind of agent", async () => {
    expect(await turnPack("connected-agent")).toEqual({
      status: "refused",
      why: "house-agent",
    });
    expect(
      await turnPack("app-question", {}, { agent: outside("hermes") })
    ).toEqual({ status: "refused", why: "outside-agent" });
  });

  it("another person's key is refused before anything is read", async () => {
    const readInputs = vi.fn(async () => inputsWith());
    expect(
      await turnPack(
        "app-question",
        {},
        { keyPersonUserId: "person-2", readInputs }
      )
    ).toEqual({ status: "refused", why: "person" });
    expect(readInputs).not.toHaveBeenCalled();
  });

  it("a space the person left is refused before anything is read, never emptied", async () => {
    h.member = false;
    const readInputs = vi.fn(async () => inputsWith());
    expect(await turnPack("app-question", {}, { readInputs })).toEqual({
      status: "refused",
      why: "space",
    });
    expect(readInputs).not.toHaveBeenCalled();
    // An agent that connects keeps today's answer.
    expect((await blockFor("hermes", null)).status).toBe("served");
  });

  it("a place the grant does not reach is refused; another failure throws", async () => {
    const { TRPCError } = await import("@trpc/server");
    const failing = (err: Error) =>
      turnPack(
        "app-question",
        {},
        {
          readInputs: async () => {
            throw err;
          },
        }
      );
    expect(await failing(new TRPCError({ code: "FORBIDDEN" }))).toEqual({
      status: "refused",
      why: "grant",
    });
    await expect(failing(new Error("pod down"))).rejects.toThrow("pod down");
  });
});

describe("what a connected agent is promised", () => {
  const wearing = (instructions: string) =>
    blockFor("hermes", { ...stored.personality, instructions });

  it("its rules are byte for byte the section the service writes", async () => {
    // The turn witnesses come from the service's own code.
    const { text } = await blockFor("hermes", null);
    expect(text.length).toBeGreaterThan(1_000);
    for (const turn of [
      "app-question",
      "pod-chat",
      "playbook-run",
      "background-task",
    ])
      expect(read(`${turn}.txt`), turn).toContain(`\n\n${text}\n\n`);
  });

  it("a role handed with a piece of work wins over its own personality", async () => {
    expect((await wearing("Be brief.")).how).toContain(
      "a role handed to you with a piece of work wins over it for that work"
    );
    expect((await blockFor("hermes", null)).how).not.toContain("handed");
  });

  it("the block always has a version; without the personality's words, none", async () => {
    const block = await wearing("Be brief.");
    expect(block.version).toMatch(/^[0-9a-f]{16}$/);
    const without = withoutPersonalityWords(block)!;
    expect("version" in without).toBe(false);
    expect(without.leftOut?.personality).toBe(true);
    expect(without.text).toBe(block.text);
  });

  it("words are too long exactly when no reply can hold them", async () => {
    const empty = JSON.stringify({ standing: await wearing("q") }).length - 1;
    const fits = await wearing("q".repeat(REPLY_CAP_CHARS - empty));
    expect(JSON.stringify({ standing: fits }).length).toBe(REPLY_CAP_CHARS);
    expect(fits.personality?.instructions).toBeTruthy();
    const over = await wearing("q".repeat(REPLY_CAP_CHARS - empty + 1));
    expect(over.personality).toEqual({
      slug: stored.personality.slug,
      name: stored.personality.name,
    });
    expect(over.how).toContain("too long to send");
    // It keeps its version: there is nothing more to send.
    expect(over.version).toMatch(/^[0-9a-f]{16}$/);
  });
});
