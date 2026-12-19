/**
 * TRIPWIRE: every source honours ONE contract (Sources wave 9783abbc, A8; the
 * founder: "agnostic for any source"). A source is a catalog tool that
 * declares an intake kind (`metadata.sync.kinds`, the set the sibling tripwire
 * `sources-declare-intake-kinds` keeps honest); the set is DERIVED from the
 * catalog checked out beside this repo (in CI: app-bases at its
 * `sibling-pins.json` pin), never hand-listed, so a new source is checked by
 * existing.
 *
 *   1. NAMING (every source): `sourceDisplayName` names it by a KNOWN service
 *      mark, and the name carries no broker's token (defect 6).
 *   2. FAILURES (every pull kind, i.e. a kind the sync runner registers for
 *      the source's tool): whatever a kind's run throws (every failure class,
 *      a refusal with no door, a plain Error, a 429, a provider setup 403) is
 *      stored with ONE remedy from `SOURCE_REMEDIES`, through the very
 *      classifier `KindRun.fail` stores (`classifyKindFailure`), and the raw
 *      error is kept apart as the detail (defect 5).
 *   3. FEED KIND STAMPING (every pull provider): a synthetic page per kind,
 *      built from that kind's OWN declared mapping paths, mapped by the kind's
 *      real mapper, merged as the first import merges, folded as its proposal
 *      folds (`foldEventTwins`), then stamped (`kindByRefOf`): every created
 *      item names a kind of that provider (defect 1). A series of two
 *      occurrences folds into one record (defect 9).
 *
 * NOT COVERED, stated: push sources (Cal.com, Discord, Fireflies, Mailgun,
 * Proton, Telegram, Unipile) have no run state, so only (1) applies to them;
 * the day one registers a sync kind, (2) and (3) check it with no edit here.
 * (3) builds items per mapping FORM (event/record, person/contact,
 * person/correspondents, channel/thread): a new form is red until it has a
 * builder, never silently skipped. The status read's "headline is never the
 * raw error" is a client rule (pod admin, S-B); here the backend half: every
 * stored failure carries its remedy.
 */
import { describe, expect, it, vi } from "vitest";

// Load-time only (as the sibling tripwire): the kind modules import them.
vi.mock("@synap/storage", () => ({ storage: {} }));
vi.mock("../services/lifecycle/move-status.js", () => ({
  moveStatus: vi.fn(),
}));

import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import {
  CAPS,
  catalogAvailable,
  catalogSources,
  walk,
  type CatalogTool,
} from "./_lib/catalog-sources.js";
import {
  CONNECTION_BROKERS,
  namesConnectionBroker,
  normalizeServiceId,
  resolveServiceIdFor,
  sourceDisplayName,
} from "@synap-core/types/service-marks";
import {
  FAILURE_ERROR_CLASSES,
  SOURCE_REMEDIES,
} from "@synap-core/types/failures";
import type { CompositeProposalOperation } from "@synap-core/types/proposals";

const API_SRC = join(import.meta.dirname, "..");
const REGISTERS_KIND = /\b(?:registerSyncKind|registerDeclaredSyncKind)\(\{/;

/** Load every module that registers a sync kind, then read the real registry. */
async function registry() {
  const kindModules = walk(API_SRC).filter((f) =>
    REGISTERS_KIND.test(readFileSync(f, "utf8"))
  );
  expect(kindModules.length).toBeGreaterThanOrEqual(4);
  for (const f of kindModules)
    await import(
      "./" + relative(import.meta.dirname, f).replace(/\.ts$/, ".js")
    );
  return import("../services/event-sync/sync-kind-registry.js");
}

const str = (v: unknown) => (typeof v === "string" ? v : null);

/** The source's name, from what its catalog tool declares. */
function nameOf(cap: (typeof CAPS)[number], tool: CatalogTool) {
  return sourceDisplayName({
    provider: str(tool.name),
    credentialRef: str(tool.credentialRef),
    service: str(tool.metadata?.service),
    capabilityName: str(cap.definition.name) ?? cap.metaName,
  });
}

describe("sources honour the source contract", () => {
  it("sees the catalog and its sources", () => {
    expect(
      catalogAvailable,
      "this tripwire needs synap-app checked out beside synap-backend (CI lays it out at its pin). Do not skip it."
    ).toBe(true);
    const sources = catalogSources();
    expect(sources.length).toBeGreaterThanOrEqual(8);
    expect(sources.map((s) => s.tool.name)).toContain("google");
  });

  it("1. naming: every source is named by a known service, never by a broker", async () => {
    // Every credential scheme the dispatcher hands to a connection broker
    // (`BROKER_SCHEMES`, derived from its handler table) is a broker the
    // naming knows: a new broker joins `CONNECTION_BROKERS`, or this is red.
    // A transport scheme (`vault://`, `mcp://`) is not a broker.
    const { BROKER_SCHEMES } =
      await import("../connectors/external-dispatch.js");
    expect(BROKER_SCHEMES.length).toBeGreaterThanOrEqual(1);
    for (const scheme of BROKER_SCHEMES) {
      expect(Object.keys(CONNECTION_BROKERS)).toContain(scheme);
    }
    // Non-vacuity: the catalog does connect sources through a broker scheme.
    expect(
      CAPS.flatMap((c) => c.definition.tools ?? []).some((t) =>
        BROKER_SCHEMES.some((s) =>
          (str(t.credentialRef) ?? "").startsWith(`${s}://`)
        )
      )
    ).toBe(true);
    // Self-check: the token test still sees a broker in a capability name.
    expect(namesConnectionBroker("Nango — Google Workspace")).toBe(true);
    expect(namesConnectionBroker("Google")).toBe(false);

    const problems: string[] = [];
    for (const { cap, tool } of catalogSources()) {
      const name = nameOf(cap, tool);
      const known =
        normalizeServiceId(str(tool.metadata?.service)) ??
        resolveServiceIdFor({
          provider: str(tool.name),
          credentialRef: str(tool.credentialRef),
        });
      if (!known)
        problems.push(
          `${cap.key} tool ${String(tool.name)} is named "${name}": no known service mark names it (declare metadata.service, or add its mark to @synap-core/types/service-marks)`
        );
      if (namesConnectionBroker(name))
        problems.push(
          `${cap.key} tool ${String(tool.name)} is named "${name}": a broker is never a source's name`
        );
    }
    expect(problems).toEqual([]);
  });

  it("2. failures: every pull kind's failure is stored with ONE remedy from the closed set", async () => {
    const { getSyncKinds, classifySyncRead, SyncReadError } = await registry();
    const { classifyKindFailure } =
      await import("../services/event-sync/connection-sync.js");
    const { classifyDispatchFailure } =
      await import("../connectors/external-dispatch.js");
    const pullKinds = catalogSources().flatMap(({ tool }) =>
      getSyncKinds(String(tool.name))
    );
    expect(pullKinds.length).toBeGreaterThanOrEqual(3);

    const read = (cap: Parameters<typeof classifySyncRead>[0]) =>
      new SyncReadError("refused", "verb", classifySyncRead(cap, "google"));
    const setup403 =
      "Calendar API has not been used in project 1 before or it is disabled. Enable it by visiting https://console.developers.google.com/apis/api/calendar-json.googleapis.com/overview?project=1 then retry.";
    const matrix: Array<[string, unknown]> = [
      ...FAILURE_ERROR_CLASSES.map(
        (errorClass) =>
          [
            `class ${errorClass}`,
            new SyncReadError("x", "verb", { errorClass }),
          ] as [string, unknown]
      ),
      ["a refusal with no door", read({ kind: "deny", reason: "no" } as never)],
      ["a plain Error", new Error("TypeError: x is undefined")],
      ["a thrown string", "boom"],
      [
        "a 429",
        read({
          kind: "error",
          message: "rate limit exceeded",
          errorClass: classifyDispatchFailure({ status: 429 }),
        } as never),
      ],
      [
        "a provider setup 403",
        read({
          kind: "error",
          message: setup403,
          errorClass: classifyDispatchFailure({
            status: 403,
            message: setup403,
          }),
        } as never),
      ],
    ];
    const problems: string[] = [];
    for (const handler of pullKinds) {
      for (const [label, err] of matrix) {
        const { message, failure } = classifyKindFailure(err);
        if (!failure.remedy || !SOURCE_REMEDIES.includes(failure.remedy))
          problems.push(
            `${handler.provider}/${handler.kind}, ${label}: stored remedy ${String(failure.remedy)}`
          );
        if (typeof message !== "string" || !message)
          problems.push(
            `${handler.provider}/${handler.kind}, ${label}: no detail kept`
          );
      }
    }
    expect(problems).toEqual([]);
    // The two classes defect 5 added are classified, not folded away.
    expect(classifyKindFailure(matrix.at(-2)![1]).failure.remedy).toBe(
      "rate_limit"
    );
    expect(classifyKindFailure(matrix.at(-1)![1]).failure).toMatchObject({
      remedy: "provider_setup",
      setupUrl: expect.stringMatching(
        /^https:\/\/console\.developers\.google\.com\//
      ),
    });
  });

  it("3. feed kind stamping: every item a pull provider's first import creates names one of its kinds", async () => {
    const { getSyncKinds } = await registry();
    const { getBuiltInMapping } =
      await import("../services/event-sync/sync-mapping.js");
    const { kindByRefOf } =
      await import("../services/event-sync/connection-sync.js");
    const { emptySyncGraph, mergeSyncGraph, foldEventTwins } =
      await import("../services/event-sync/sync-graph.js");

    const providers = [
      ...new Set(
        catalogSources()
          .map(({ tool }) => String(tool.name))
          .filter((p) => getSyncKinds(p).length > 0)
      ),
    ];
    expect(providers).toContain("google");

    const problems: string[] = [];
    let stamped = 0;
    for (const provider of providers) {
      const graph = emptySyncGraph();
      const refKind = new Map<string, string>();
      for (const handler of getSyncKinds(provider)) {
        const mapping = getBuiltInMapping(provider, handler.kind);
        if (!mapping) {
          problems.push(
            `${provider}/${handler.kind}: no declared mapping to build items from`
          );
          continue;
        }
        const items = syntheticItems(mapping as unknown as Mapping);
        if (!items) {
          problems.push(
            `${provider}/${handler.kind}: no synthetic builder for the form ${String((mapping as unknown as Mapping).form)}: add one here`
          );
          continue;
        }
        const kindGraph = handler.mapItems(items).graph;
        if (
          kindGraph.entities.length === 0 &&
          !(kindGraph.records ?? []).length
        )
          problems.push(
            `${provider}/${handler.kind}: the synthetic page mapped to nothing`
          );
        for (const e of kindGraph.entities)
          if (!refKind.has(e.ref)) refKind.set(e.ref, handler.kind);
        mergeSyncGraph(graph, kindGraph);
        // A series of two occurrences is ONE record (defect 9).
        if ((mapping as unknown as Mapping).record?.series) {
          const events = kindGraph.entities.filter(
            (e) => e.profileSlug === "event"
          );
          if (events.length !== 1)
            problems.push(
              `${provider}/${handler.kind}: two occurrences of one series landed as ${events.length} records`
            );
        }
      }
      const folded = foldEventTwins(graph);
      const operations: CompositeProposalOperation[] = folded.entities.map(
        (e) =>
          ({
            op: "create_entity",
            ref: e.ref,
            profileSlug: e.profileSlug,
            title: e.title,
            properties: e.properties,
          }) as CompositeProposalOperation
      );
      const kinds = new Set(getSyncKinds(provider).map((h) => h.kind));
      const byRef = kindByRefOf(operations, (ref) => refKind.get(ref));
      for (const op of operations) {
        const ref = (op as { ref?: string }).ref!;
        const kind = byRef[ref];
        if (!kind || !kinds.has(kind))
          problems.push(
            `${provider}: created item ${ref} names no kind of ${provider} (${String(kind)})`
          );
        else stamped += 1;
      }
    }
    expect(problems).toEqual([]);
    expect(stamped).toBeGreaterThanOrEqual(3);
  });
});

// ── Synthetic items from a mapping's own paths ─────────────────────────────────

type Condition = {
  path: string;
  equals?: unknown;
  contains?: unknown;
  matches?: unknown;
};
type Mapping = {
  form: string;
  record: Record<string, unknown> & {
    series?: { id: string; rule?: string };
  };
};

/** Write `value` at a mapping path (its first alternative; `[k=v]` / `[k?]` selectors build a one-element list). */
function writePath(
  target: Record<string, unknown>,
  expr: string,
  value: unknown
) {
  const path = expr.split("|")[0]!;
  const segments: string[] = [];
  let buf = "";
  let depth = 0;
  for (const ch of path) {
    if (ch === "[") depth += 1;
    if (ch === "]") depth -= 1;
    if (ch === "." && depth === 0) {
      segments.push(buf);
      buf = "";
      continue;
    }
    buf += ch;
  }
  segments.push(buf);
  let node: Record<string, unknown> = target;
  segments.forEach((seg, i) => {
    const last = i === segments.length - 1;
    const open = seg.indexOf("[");
    if (open < 0) {
      if (last) node[seg] = value;
      else node = (node[seg] ??= {}) as Record<string, unknown>;
      return;
    }
    const key = seg.slice(0, open);
    const inner = seg.slice(open + 1, -1).replace(/\?$/, "");
    const list = ((node[key] as unknown[]) ??= []) as Record<string, unknown>[];
    const eq = inner.indexOf("=");
    // `[k=v]`: the element whose k is v (one per value); `[k?]`: the first.
    let el =
      eq >= 0
        ? list.find((x) => x[inner.slice(0, eq)] === inner.slice(eq + 1))
        : list[0];
    if (!el) {
      el = {};
      list.push(el);
      if (eq >= 0) writePath(el, inner.slice(0, eq), inner.slice(eq + 1));
      else writePath(el, inner, true);
    }
    if (last) node[key] = value;
    else node = el;
  });
}

/** A value that makes `condition` hold. */
function satisfy(target: Record<string, unknown>, c: Condition) {
  if (c.equals !== undefined) writePath(target, c.path, c.equals);
  else if (c.contains !== undefined) writePath(target, c.path, [c.contains]);
  else writePath(target, c.path, true);
}

const DAY = 86_400_000;
const at = (days: number) => new Date(Date.now() + days * DAY).toISOString();

/** A page of items for a mapping, per form; null for a form with no builder. */
function syntheticItems(mapping: Mapping): unknown[] | null {
  const r = mapping.record;
  const s = (k: string) => (typeof r[k] === "string" ? (r[k] as string) : null);
  if (mapping.form === "record") {
    const occurrence = (n: number) => {
      const item: Record<string, unknown> = {};
      writePath(item, s("id")!, `occ-${n}`);
      writePath(item, s("start")!, at(n));
      if (s("end")) writePath(item, s("end")!, at(n));
      if (s("title")) writePath(item, s("title")!, "Weekly sync");
      if (r.series) writePath(item, r.series.id, "series-1");
      const a = r.attendees as { list: string; email: string } | undefined;
      if (a) {
        const attendee: Record<string, unknown> = {};
        writePath(attendee, a.email, "ann@acme-corp.io");
        writePath(item, a.list, [attendee]);
      }
      return item;
    };
    // Two occurrences: one series when the mapping declares one.
    return [occurrence(1), occurrence(8)];
  }
  if (mapping.form === "contact") {
    const item: Record<string, unknown> = {};
    writePath(item, s("id")!, "contact-1");
    if (s("name")) writePath(item, s("name")!, "Bo Lind");
    if (s("email")) writePath(item, s("email")!, "bo@acme-corp.io");
    if (s("phone")) writePath(item, s("phone")!, "+33612345678");
    return [item];
  }
  if (mapping.form === "correspondents" || mapping.form === "thread") {
    const m = r.message as {
      id?: string;
      time?: string;
      fromSelf: Condition;
      from: string;
      addresses: string[];
      subject?: string;
    };
    const message = (n: number, self: boolean) => {
      const msg: Record<string, unknown> = {};
      if (m.id) writePath(msg, m.id, `m-${n}`);
      if (m.time) writePath(msg, m.time, String(Date.now() - n * 1000));
      if (self) satisfy(msg, m.fromSelf);
      writePath(msg, m.from, self ? "me@perso.me" : "Cy <cy@acme-corp.io>");
      for (const path of m.addresses)
        if (path !== m.from)
          writePath(msg, path, self ? "cy@acme-corp.io" : "me@perso.me");
      if (m.subject) writePath(msg, m.subject, "Lunch");
      return msg;
    };
    const item: Record<string, unknown> = {};
    writePath(item, s("id")!, "thread-1");
    writePath(item, s("messages")!, [message(1, false), message(2, true)]);
    const bodies = r.bodies as
      { list: string; id: string; text: string } | undefined;
    if (bodies) {
      const body = (n: number) => {
        const b: Record<string, unknown> = {};
        writePath(b, bodies.id, `m-${n}`);
        writePath(b, bodies.text, "Hello");
        return b;
      };
      writePath(item, bodies.list, [body(1), body(2)]);
    }
    return [item];
  }
  return null;
}
