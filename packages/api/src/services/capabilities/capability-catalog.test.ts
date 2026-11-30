import { describe, it, expect } from "vitest";
import {
  extractParamsSchema,
  deriveConnection,
  verbType,
} from "./capability-catalog.js";
import { READ_ONLY_BUILTIN_VERBS } from "./builtin-verbs.js";

/**
 * `verbType` (the direction axis) for BUILTIN verbs must never disagree with the
 * execute gate (`execute-capability.ts`, `skillRow.kind === "builtin" &&
 * READ_ONLY_BUILTIN_VERBS.has(skillRow.name)`). Reachability, not shape: iterate
 * the REAL exported Set (never a hand-listed copy) so a verb added to the gate is
 * automatically covered here too. The run-posture label is `runPosture`'s job
 * (run-posture.doors.test.ts), not this classifier's.
 */
describe("verbType — builtin read classification derives from the execute gate", () => {
  it("is non-vacuous: the gate's read-only set has a plausible number of members", () => {
    expect(READ_ONLY_BUILTIN_VERBS.size).toBeGreaterThan(5);
  });

  it("classifies every READ_ONLY_BUILTIN_VERBS member as read, including dotted names", () => {
    for (const verbId of READ_ONLY_BUILTIN_VERBS) {
      expect(verbType(verbId, null, "builtin")).toBe("read");
    }
  });

  it("keeps a known WRITE builtin non-read", () => {
    expect(verbType("entity.create", null, "builtin")).not.toBe("read");
  });

  it("does not classify a non-builtin skill as read merely by sharing a name with a builtin verb", () => {
    // "graph.relations" is a READ_ONLY_BUILTIN_VERBS member whose tokens
    // ("graph", "relations") match neither READ_TOKEN nor ACTION_TOKEN, so a
    // non-builtin skill of the same name must fall through to the "write"
    // default — the gate-derived fast path must require kind === "builtin".
    expect(verbType("graph.relations", null, "declarative")).toBe("write");
    expect(verbType("graph.relations", null, "builtin")).toBe("read");
  });
});

/**
 * `extractParamsSchema` — the projection every run form / inspector reads.
 *
 * The seeded corpus declares ZERO JSON-schema `parameters`; 54 of 75 skills use
 * the FLAT convention (`{ "prompt": "string?" }`), whose value carries BOTH the
 * type and the optionality. That value used to be discarded, so 151 params
 * across 54 verbs rendered as identical required-looking text boxes. These tests
 * pin the eight-token vocabulary AND the degradation contract: an unparseable
 * value must still yield a NAMED param, never a throw and never a drop.
 */
describe("extractParamsSchema — flat convention", () => {
  // The closed vocabulary actually present in the seeds, both polarities.
  const cases: [string, string, boolean][] = [
    ["string", "string", true],
    ["string?", "string", false],
    ["number", "number", true],
    ["number?", "number", false],
    ["boolean?", "boolean", false],
    ["array", "array", true],
    ["array?", "array", false],
    ["object?", "object", false],
  ];

  for (const [token, type, required] of cases) {
    it(`parses "${token}" → type ${type}, required ${required}`, () => {
      expect(extractParamsSchema({ p: token })).toEqual([
        { name: "p", type, required },
      ]);
    });
  }

  it("parses a whole multi-param skill, preserving declaration order", () => {
    expect(
      extractParamsSchema({
        entityId: "string",
        limit: "number?",
        includeDrafts: "boolean?",
      })
    ).toEqual([
      { name: "entityId", type: "string", required: true },
      { name: "limit", type: "number", required: false },
      { name: "includeDrafts", type: "boolean", required: false },
    ]);
  });

  it("accepts `integer` — the next primitive an author would reach for", () => {
    expect(extractParamsSchema({ n: "integer?" })).toEqual([
      { name: "n", type: "integer", required: false },
    ]);
  });

  it("tolerates surrounding whitespace", () => {
    expect(extractParamsSchema({ p: "  string?  " })).toEqual([
      { name: "p", type: "string", required: false },
    ]);
  });
});

describe("extractParamsSchema — degradation (never throw, never drop)", () => {
  it("keeps an UNKNOWN token as a named-but-untyped param", () => {
    // A freehand value an author might write instead of a type token.
    expect(extractParamsSchema({ to: "the recipient's email" })).toEqual([
      { name: "to" },
    ]);
  });

  it("keeps a param whose value is not a string at all", () => {
    expect(
      extractParamsSchema({ a: 42, b: null, c: { nested: true }, d: ["x"] })
    ).toEqual([{ name: "a" }, { name: "b" }, { name: "c" }, { name: "d" }]);
  });

  it("does not treat a bare '?' as a typed param", () => {
    expect(extractParamsSchema({ p: "?" })).toEqual([{ name: "p" }]);
  });

  it("degrades PER PARAM — one bad value never poisons its siblings", () => {
    expect(
      extractParamsSchema({ good: "string", bad: "whatever", also: "number?" })
    ).toEqual([
      { name: "good", type: "string", required: true },
      { name: "bad" },
      { name: "also", type: "number", required: false },
    ]);
  });

  it("returns [] for a non-object blob and never throws", () => {
    expect(extractParamsSchema(null)).toEqual([]);
    expect(extractParamsSchema(undefined)).toEqual([]);
    expect(extractParamsSchema("string")).toEqual([]);
    expect(extractParamsSchema(["a"])).toEqual([]);
    expect(extractParamsSchema({})).toEqual([]);
  });
});

describe("extractParamsSchema — JSON-schema shape is unchanged", () => {
  it("still reads properties / required / description", () => {
    expect(
      extractParamsSchema({
        properties: {
          q: { type: "string", description: "Search text" },
          n: { type: "number" },
        },
        required: ["q"],
      })
    ).toEqual([
      { name: "q", type: "string", required: true, description: "Search text" },
      { name: "n", type: "number", required: false },
    ]);
  });

  it("does NOT apply flat parsing inside a JSON-schema blob", () => {
    // `properties` wins; the `?` convention is a flat-shape-only encoding.
    expect(
      extractParamsSchema({ properties: { q: { type: "string?" } } })
    ).toEqual([{ name: "q", type: "string?", required: false }]);
  });
});

/**
 * `deriveConnection` — the connection state machine, incl. the 0229 health branch.
 *
 * The wave's core promise: "connected" must mean USABLE, not merely LISTED. A
 * provider that Nango still lists but whose health mirror flagged `needs_reauth`
 * (its connectionId in `reauthConnIds`) must read `expired`, NOT `connected` — else
 * the surface hides a dead token and the next run 500s. These pin that branch plus
 * the surrounding derivations so a regression can't silently un-wire it.
 */
describe("deriveConnection — provider connection health", () => {
  const CONN = "prod-nango-connection-id-abc123";
  const base = {
    providerAvailable: new Set<string>(["google"]),
    vaultMeta: new Map(),
    vaultExists: new Set<string>(),
    reauthConnIds: new Set<string>(),
  };

  it("listed + healthy → connected", () => {
    const conn = {
      ...base,
      providerConn: new Map([["google", CONN]]),
      reauthConnIds: new Set<string>(),
    };
    expect(deriveConnection(["nango://google"], false, conn)).toMatchObject({
      kind: "provider",
      provider: "google",
      state: "connected",
      account: CONN,
    });
  });

  it("listed but health-mirror says needs_reauth → expired (the 0229 fix)", () => {
    const conn = {
      ...base,
      providerConn: new Map([["google", CONN]]),
      reauthConnIds: new Set<string>([CONN]),
    };
    expect(deriveConnection(["nango://google"], false, conn)).toMatchObject({
      state: "expired",
      account: CONN,
    });
  });

  it("not listed, provider declared → missing (connectable), never expired", () => {
    const conn = { ...base, providerConn: new Map<string, string>() };
    expect(deriveConnection(["nango://google"], false, conn)).toMatchObject({
      state: "missing",
    });
  });

  it("not listed, availability KNOWN-absent → unavailable", () => {
    const conn = {
      ...base,
      providerConn: new Map<string, string>(),
      providerAvailable: new Set<string>(["slack"]), // google not declared
    };
    expect(deriveConnection(["nango://google"], false, conn)).toMatchObject({
      state: "unavailable",
    });
  });

  it("not listed, availability UNKNOWN (null) → missing, not unavailable", () => {
    const conn = {
      ...base,
      providerConn: new Map<string, string>(),
      providerAvailable: null,
    };
    expect(deriveConnection(["nango://google"], false, conn)).toMatchObject({
      state: "missing",
    });
  });
});

/**
 * `deriveConnection` reads WHAT a capability needs from the shared
 * `deriveCapabilityAuth` (@synap-core/types/capability-manifest), the rule the
 * control plane's card hint also follows. The discriminating row: an MCP-only
 * capability (the catalog's `datagouv`) used to read "needs a vault key"
 * because any ref that was not nango:// or vault:// counted as one.
 */
describe("deriveConnection — what it needs, from the shared derivation", () => {
  const none = {
    providerConn: new Map<string, string>(),
    providerAvailable: null,
    vaultMeta: new Map(),
    vaultExists: new Set<string>(["secret-1"]),
    reauthConnIds: new Set<string>(),
  };

  it("an mcp:// tool with no vault[] needs no connection", () => {
    expect(deriveConnection(["mcp://datagouv"], false, none)).toEqual({
      required: false,
      kind: null,
      state: "missing",
    });
  });

  it("an mcp:// tool whose server takes a vault[] key still needs that key", () => {
    expect(deriveConnection(["mcp://freellmapi"], true, none)).toEqual({
      required: true,
      kind: "vault",
      state: "missing",
    });
  });

  it("a template-local vault ref needs a key; an existing vault:// reads its row", () => {
    expect(deriveConnection(["apiKeySecret"], true, none)).toMatchObject({
      required: true,
      kind: "vault",
      state: "missing",
    });
    expect(deriveConnection(["vault://secret-1"], false, none)).toMatchObject({
      kind: "vault",
      state: "connected",
      account: "secret-1",
    });
  });
});
