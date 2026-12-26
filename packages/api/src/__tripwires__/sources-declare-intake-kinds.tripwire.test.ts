/**
 * TRIPWIRE: a capability whose records come into the pod by a door DECLARES
 * that intake kind in the catalog, and only such a capability declares one.
 *
 * The founder's rule (decision proposal 3e2583e6, design be766def §1): "a
 * capability is a source when its manifest declares an intake kind; a tool is
 * actions only". Until 16 Dec 2026 seven capabilities brought records in by a
 * door their manifest never named (mailgun, proton, discord, telegram, unipile,
 * fireflies, cal.com), so "is it a source" could not be read from the catalog.
 * A declaration is `tools[].metadata.sync.kinds.<kind>` with its `arrival`
 * (pull | push | feed), on the catalog tool the door lands through.
 *
 * The set of doors is DERIVED here, where the doors are:
 *   1. the sync runner's registered kinds (`getSyncProviders`, the real
 *      registry, after loading every module that registers one, found by a
 *      scan for `registerSyncKind({` / `registerDeclaredSyncKind({`): a provider's
 *      tools are the catalog tools that connect through it (`toolsForProvider`)
 *      or carry its name;
 *   2. the token webhook routes, `INBOUND_WEBHOOK_PROVIDERS` rows whose
 *      `lands` is `records` (each row MUST classify itself: the field is
 *      required by its type);
 *   3. every source file that calls the inbound message sink
 *      (`landInboundMessage(` / `recordInboundMessage(`), found by a scan; each
 *      such file is classified in `MESSAGE_DOORS` below, and an unclassified
 *      caller, or a classification whose file no longer calls, is red.
 *   4. the declared-record engine (`declared-record-kinds.ts`, design D7): a
 *      tool row's `record.<kind>` keys run with no kind registered in code;
 *      the runner asks `syncKindsFor`, which builds one handler per key
 *      (`declaredRecordHandlers`), so a tool whose row it builds a handler for
 *      is landed by that door (Spotify's tracks and playlists, app-bases #231).
 * Then, against the catalog checked out beside this repo (in CI: app-bases at
 * its `sibling-pins.json` pin): every tool those doors land through declares a
 * kind, and every tool that declares a kind is one of them (a declared kind
 * no door fills promises records that never come: Canva waits for S6).
 *
 * NOT COVERED, measured where possible: the message-door scan is lexical and
 * per FILE (a second door added to an already classified file is not seen);
 * the unipile mapping is INFERRED (the messaging webhook and the history import
 * read the Unipile connector from the pod's settings, not a catalog tool row;
 * the design names `unipile-linkedin` as its capability); Storybook is exempt
 * (its manifest declares no tool to declare on, finding 7ed2de21), and the
 * exemption goes red the day it is no longer needed. Feed pollers
 * (`source_configs`: RSS, ICS) are outside the catalog and not checked.
 */

import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  CATALOG,
  CAPS,
  catalogAvailable,
  declaredKinds,
  walk,
  type CatalogTool as Tool,
} from "./_lib/catalog-sources.js";

// Load-time only (as storybook-sync.test.ts): the kind modules import them.
vi.mock("@synap/storage", () => ({ storage: {} }));
vi.mock("../services/lifecycle/move-status.js", () => ({
  moveStatus: vi.fn(),
}));

import {
  INTAKE_TYPES,
  INTAKE_TYPE_ALIASES,
  resolveIntakeType,
} from "@synap-core/types/capability-intents";
import { INBOUND_WEBHOOK_PROVIDERS } from "../services/webhooks/inbound-webhook-providers.js";
import { toolsForProvider } from "../connectors/provider-template.js";
import { declaredRecordHandlers } from "../services/event-sync/declared-record-kinds.js";

const API_SRC = join(import.meta.dirname, "..");

/** Each file that calls the inbound message sink: the catalog tools it lands through, or why it is not a source's door. */
const MESSAGE_DOORS: Record<
  string,
  | { tools: string[] }
  | { bridge: true }
  | { notADoor: "the-sink" | "on-request" }
> = {
  // mailgun's token route and the Unipile messaging webhook (INFERRED tool).
  "routers/webhooks-inbound.ts": { tools: ["mailgun", "unipile_linkedin"] },
  // The bridge delivers for every catalog tool it transports.
  "routers/hub-protocol/rest/messaging.ts": { bridge: true },
  "routers/hub-protocol/rest/discord.ts": { tools: ["discord"] },
  "services/fireflies/run-fireflies-ingest.ts": { tools: ["fireflies"] },
  // Runs on its own when a Unipile account connects (INFERRED tool).
  "services/connectors/messaging-history-import.ts": {
    tools: ["unipile_linkedin"],
  },
  // The connection sync's channel records (a Gmail thread and its messages).
  "services/event-sync/land-channel-records.ts": { tools: ["google"] },
  // The sink's own door; its callers are scanned.
  "services/connectors/land-inbound-message.ts": { notADoor: "the-sink" },
  // A verb's answer: records land because someone asked (a tool's action).
  "services/capabilities/builtin-verbs.ts": { notADoor: "on-request" },
};

/** Registered sync providers the catalog cannot declare for yet, with why. */
const EXEMPT_SYNC_PROVIDERS: Record<string, string> = {
  storybook:
    "its manifest declares no tool (finding 7ed2de21): nothing to declare on",
};

const REGISTERS_KIND = /\b(?:registerSyncKind|registerDeclaredSyncKind)\(\{/;

const SINK_CALL =
  /(?<!function\s)\b(?:landInboundMessage|recordInboundMessage)\(/;

const toolsNamed = (name: string) =>
  CAPS.flatMap((c) =>
    (c.definition.tools ?? [])
      .filter((t) => t.name === name)
      .map((t) => ({ cap: c.key, tool: t }))
  );

describe("sources declare their intake kinds", () => {
  it("can see the catalog it checks", () => {
    expect(
      catalogAvailable,
      `Cannot find ${CATALOG}: this tripwire needs synap-app checked out beside synap-backend (CI lays it out at its pin). Do not skip it.`
    ).toBe(true);
    expect(CAPS.length).toBeGreaterThanOrEqual(50);
  });

  it("every message-sink caller is classified, and every classification still calls", () => {
    const callers = walk(API_SRC)
      .filter((f) => SINK_CALL.test(readFileSync(f, "utf8")))
      .map((f) => relative(API_SRC, f))
      .sort();
    // Non-vacuity: the scan still sees the sink's known callers.
    expect(callers.length).toBeGreaterThanOrEqual(5);
    expect(SINK_CALL.test("await landInboundMessage({")).toBe(true);
    expect(SINK_CALL.test("export async function recordInboundMessage(")).toBe(
      false
    );
    expect(callers).toEqual(Object.keys(MESSAGE_DOORS).sort());
  });

  it("every tool a door lands through declares an intake kind, and only those declare one", async () => {
    // 1. The sync runner's kinds: load every module that registers one.
    const kindModules = walk(API_SRC).filter((f) =>
      REGISTERS_KIND.test(readFileSync(f, "utf8"))
    );
    expect(kindModules.length).toBeGreaterThanOrEqual(4);
    for (const f of kindModules)
      await import(
        "./" + relative(import.meta.dirname, f).replace(/\.ts$/, ".js")
      );
    const { getSyncProviders } =
      await import("../services/event-sync/sync-kind-registry.js");
    const syncProviders = getSyncProviders();
    expect([...syncProviders].sort()).toEqual(
      expect.arrayContaining(["google", "storybook"])
    );

    const required = new Map<string, string>(); // `${cap}/${tool}` → the door
    const needTool = (cap: string, tool: Tool, door: string) =>
      required.set(`${cap}/${String(tool.name)}`, door);
    const problems: string[] = [];

    for (const provider of syncProviders) {
      const tools = CAPS.flatMap((c) =>
        [
          ...(toolsForProvider(c.definition, provider) as Tool[]),
          ...(c.definition.tools ?? []).filter((t) => t.name === provider),
        ].map((tool) => ({ cap: c.key, tool }))
      );
      if (provider in EXEMPT_SYNC_PROVIDERS) {
        if (tools.length > 0)
          problems.push(
            `sync provider ${provider} is exempt (${EXEMPT_SYNC_PROVIDERS[provider]}) but the catalog now ships its tool: drop the exemption`
          );
        continue;
      }
      if (tools.length === 0)
        problems.push(
          `sync provider ${provider}: no catalog tool connects through it`
        );
      for (const { cap, tool } of tools)
        needTool(cap, tool, `sync ${provider}`);
    }

    // 2. Token webhook routes that bring records in.
    for (const [route, spec] of Object.entries(INBOUND_WEBHOOK_PROVIDERS)) {
      if (spec.lands !== "records") continue;
      const tools = toolsNamed(spec.toolName);
      if (tools.length === 0)
        problems.push(
          `webhook ${route}: no catalog capability ships the tool ${spec.toolName}`
        );
      for (const { cap, tool } of tools)
        needTool(cap, tool, `webhook ${route}`);
    }

    // 3. The message sink's doors.
    for (const [file, door] of Object.entries(MESSAGE_DOORS)) {
      if ("notADoor" in door) continue;
      const tools =
        "bridge" in door
          ? CAPS.flatMap((c) =>
              (c.definition.tools ?? [])
                .filter((t) => t.config?.transport === "bridge")
                .map((tool) => ({ cap: c.key, tool }))
            )
          : door.tools.flatMap(toolsNamed);
      if (
        tools.length === 0 ||
        ("tools" in door && door.tools.some((n) => toolsNamed(n).length === 0))
      )
        problems.push(
          `message door ${file}: a tool it lands through is not in the catalog`
        );
      for (const { cap, tool } of tools)
        needTool(cap, tool, `messages via ${file}`);
    }

    // 4. The declared-record engine: the handlers it builds from a row.
    for (const c of CAPS)
      for (const tool of c.definition.tools ?? [])
        if (
          declaredRecordHandlers(
            String(tool.name),
            (tool.metadata ?? null) as Record<string, unknown> | null
          ).length > 0
        )
          needTool(c.key, tool, "declared records");

    // Non-vacuity: the derived set covers the doors this was written against.
    expect(required.size).toBeGreaterThanOrEqual(8);

    for (const [id, door] of required) {
      const [cap, name] = id.split("/") as [string, string];
      const tool = CAPS.find((c) => c.key === cap)!.definition.tools!.find(
        (t) => t.name === name
      )!;
      if (declaredKinds(tool).length === 0)
        problems.push(
          `${cap} tool ${name} brings records in (${door}) but declares no intake kind: add metadata.sync.kinds.<kind> with its arrival`
        );
    }
    for (const c of CAPS)
      for (const t of c.definition.tools ?? [])
        if (
          declaredKinds(t).length > 0 &&
          !required.has(`${c.key}/${String(t.name)}`)
        )
          problems.push(
            `${c.key} tool ${String(t.name)} declares ${declaredKinds(t).join(", ")} but no door of the pod lands its records`
          );

    expect(problems).toEqual([]);
  });

  it("every declared intake key is an intake type or a listed alias", () => {
    const problems: string[] = [];
    let seen = 0;
    for (const c of CAPS)
      for (const t of c.definition.tools ?? [])
        for (const key of declaredKinds(t)) {
          seen += 1;
          if (resolveIntakeType(key) === undefined)
            problems.push(
              `${c.file} tool ${String(t.name)} declares intake key "${key}", which is not a INTAKE_TYPES member (${INTAKE_TYPES.map((s) => s.key).join(", ")}) or a INTAKE_TYPE_ALIASES key (${Object.keys(INTAKE_TYPE_ALIASES).join(", ")}): use a listed type`
            );
        }
    // Non-vacuity: the scan sees the catalog's declarations.
    expect(seen).toBeGreaterThanOrEqual(8);
    expect(problems).toEqual([]);
  });
});
