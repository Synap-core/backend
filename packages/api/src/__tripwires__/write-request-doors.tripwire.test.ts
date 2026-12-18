/**
 * TRIPWIRE: every write door is under the guarded-write wrapper
 * (`services/write-receipts/write-requests.ts`: "no answer delivered means not
 * done yet", `pending` + `operationId` on a timeout) or is allowlisted with
 * its reason (`write-request-doors.allowlist.json`). Plan 7684aee5 section A
 * (PR 3: every door, the `next-pr` part emptied); reports 8bbb8f15, 4b96ded2,
 * a6bce662.
 *
 * The write doors are DERIVED, never hand-listed:
 *  - MCP: every defined tool (`definedToolNames`, the registry `tools.list()`
 *    serves) that is not read-only (`readOnlyToolNames`).
 *  - Hub REST: every SERVED route (`hubProtocolRestApp.routes`) that is not a
 *    GET/HEAD and that the fence does not class a read (`hubRouteClass`).
 * Guarded means REACHED, not declared: an MCP tool the one dispatcher sends
 * through `runWriteRequest` (`toolGuardedWrite`: every write tool but the
 * dispatcher), a Hub route whose SERVED handler is the `guardedHubWrite`
 * wrapper (its marker, set by `guardHubWrites` at registration).
 *
 * The allowlist is held EXACT: a new write door outside the wrapper (a tool
 * the dispatcher would not guard, a route mounted around `guardHubWrites`) is
 * red until it is guarded or listed with a reason; an entry that is no longer
 * an unguarded write door is red until it is removed. The runtime's own
 * exemption (`unguardedHubRoute`) must give each listed Hub route the same
 * reason.
 *
 * Negative control (`negctl/feat/write-doors-under-wrapper`): mount a write
 * route around the hook, and take one MCP write tool off the wrapper: "every
 * write door is guarded or allowlisted" goes red naming both.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "fs";
import {
  definedToolNames,
  readOnlyToolNames,
  toolGuardedWrite,
} from "../routers/mcp/define-tool.js";
import { hubRouteClass } from "../access/grant-door-fence.js";
import { hubProtocolRestApp } from "../routers/hub-protocol-rest.js";
import {
  EXTERNAL_HUB_WRITE_ROUTES,
  GUARDED_FENCE_READ_ROUTES,
  GUARDED_HUB_WRITE,
  SECRET_HUB_WRITE_PATHS,
  unguardedHubRoute,
} from "../routers/hub-protocol/_middleware/guarded-write.js";

interface Allowlist {
  reasons: Record<string, string>;
  mcp: Record<string, string>;
  hub: Record<string, string>;
}

const ALLOW = JSON.parse(
  readFileSync(
    new URL("./write-request-doors.allowlist.json", import.meta.url),
    "utf8"
  )
) as Allowlist;

const ID = "3f2a1b4c-5d6e-4f70-8192-a3b4c5d6e7f8";
/** `/files/:entityId/url` → a path the fence's regexes can be asked about. */
function concrete(path: string): string {
  return path.replace(/:[A-Za-z0-9_]+(\{[^}]*\})?\??/g, ID).replace(/\*/g, "x");
}

/** The MCP write doors: defined tools that are not read-only. */
function mcpWriteDoors(): string[] {
  const readOnly = readOnlyToolNames();
  return definedToolNames().filter((n) => !readOnly.has(n));
}

interface HubDoor {
  door: string;
  guardedPath: string | null;
}

/**
 * The served non-GET Hub routes, each with the guarded marker of its handler.
 * `writesOnly` drops the routes the fence classes a read (`hubRouteClass`).
 */
function hubServedDoors(writesOnly: boolean): HubDoor[] {
  const byKey = new Map<string, HubDoor>();
  for (const r of hubProtocolRestApp.routes as Array<{
    method: string;
    path: string;
    handler: unknown;
  }>) {
    if (r.method === "ALL" || r.method === "GET" || r.method === "HEAD")
      continue;
    if (writesOnly && hubRouteClass(r.method, concrete(r.path)) === "read")
      continue;
    const door = `${r.method} ${r.path}`;
    const marker = (r.handler as Record<symbol, unknown> | null)?.[
      GUARDED_HUB_WRITE
    ];
    const prev = byKey.get(door);
    byKey.set(door, {
      door,
      guardedPath:
        typeof marker === "string" ? marker : (prev?.guardedPath ?? null),
    });
  }
  return [...byKey.values()];
}

/** The doors neither guarded nor allowlisted (pure, so its red is provable). */
export function unguardedDoors(
  doors: readonly string[],
  guarded: (door: string) => boolean,
  allowed: Record<string, string>
): string[] {
  return doors.filter((d) => !guarded(d) && !Object.hasOwn(allowed, d));
}

const mcpDoors = mcpWriteDoors();
const isGuardedMcpWriteTool = (tool: string) => toolGuardedWrite(tool) !== null;
const hubDoors = hubServedDoors(true);
/** Every served non-GET route, reads included (a guarded door may be one). */
const hubServed = hubServedDoors(false);
const hubGuarded = (door: string) =>
  hubServed.find((d) => d.door === door)?.guardedPath != null;

describe("tripwire: every write door is guarded or allowlisted", () => {
  it("finds the doors it scans, and most are guarded (non-vacuity)", () => {
    expect(mcpDoors.length).toBeGreaterThan(50);
    expect(hubDoors.length).toBeGreaterThan(150);
    expect(mcpDoors).toContain("synap_capture");
    expect(hubDoors.map((d) => d.door)).toContain("POST /capture/graph");
    expect(mcpDoors.filter(isGuardedMcpWriteTool).length).toBeGreaterThan(50);
    expect(hubDoors.filter((d) => hubGuarded(d.door)).length).toBeGreaterThan(
      150
    );
  });

  it("every MCP write tool is guarded or allowlisted with a reason", () => {
    expect(unguardedDoors(mcpDoors, isGuardedMcpWriteTool, ALLOW.mcp)).toEqual(
      []
    );
  });

  it("every Hub REST write route is guarded or allowlisted with a reason", () => {
    expect(
      unguardedDoors(
        hubDoors.map((d) => d.door),
        hubGuarded,
        ALLOW.hub
      )
    ).toEqual([]);
  });

  it("the check goes red on a door outside the wrapper (it can fire)", () => {
    expect(
      unguardedDoors(
        [...mcpDoors, "synap_new_write"],
        isGuardedMcpWriteTool,
        ALLOW.mcp
      )
    ).toEqual(["synap_new_write"]);
    expect(
      unguardedDoors(["POST /capture/graph", "POST /new-write"], hubGuarded, {})
    ).toEqual(["POST /new-write"]);
  });

  it("every allowlist entry is an unguarded write door and names a reason", () => {
    const stale = [
      ...Object.keys(ALLOW.mcp).filter(
        (d) => !mcpDoors.includes(d) || isGuardedMcpWriteTool(d)
      ),
      ...Object.keys(ALLOW.hub).filter(
        (d) => !hubDoors.some((h) => h.door === d) || hubGuarded(d)
      ),
    ];
    expect(stale).toEqual([]);
    const reasonless = [
      ...Object.entries(ALLOW.mcp),
      ...Object.entries(ALLOW.hub),
    ]
      .filter(([, reason]) => !ALLOW.reasons[reason]?.trim())
      .map(([d]) => d);
    expect(reasonless).toEqual([]);
  });

  it("every guarded MCP tool is a write tool (no stale declaration)", () => {
    expect(
      definedToolNames()
        .filter(isGuardedMcpWriteTool)
        .filter((t) => !mcpDoors.includes(t))
    ).toEqual([]);
  });

  it("nothing is left for a next PR: every entry is a door the wrapper must never take", () => {
    expect(Object.keys(ALLOW.reasons).sort()).toEqual([
      "dispatcher",
      "no-principal-or-secret",
    ]);
    expect(Object.entries(ALLOW.mcp)).toEqual([
      ["synap_call_tool", "dispatcher"],
    ]);
  });

  it("the runtime leaves out exactly the allowlisted Hub routes, for the same reason", () => {
    const wrong = Object.entries(ALLOW.hub)
      .filter(([door, reason]) => {
        const [method, path] = door.split(" ") as [string, string];
        return unguardedHubRoute(method, path) !== reason;
      })
      .map(([door]) => door);
    expect(wrong).toEqual([]);
  });

  it("each guarded route's wrapper is its own (it names the route it serves)", () => {
    const foreign = (
      hubProtocolRestApp.routes as Array<{
        method: string;
        path: string;
        handler: unknown;
      }>
    )
      .filter((r) => {
        const marker = (r.handler as Record<symbol, unknown> | null)?.[
          GUARDED_HUB_WRITE
        ];
        return typeof marker === "string" && marker !== r.path;
      })
      .map((r) => `${r.method} ${r.path}`);
    expect(foreign).toEqual([]);
  });

  it("the external routes and the secret paths name served routes (no stale entry)", () => {
    // Served and guarded (`/capabilities/execute` is a fence read: it is in
    // the served set, not the write-class one).
    expect(
      [...EXTERNAL_HUB_WRITE_ROUTES, ...GUARDED_FENCE_READ_ROUTES].filter(
        (d) => !hubServed.some((h) => h.door === d) || !hubGuarded(d)
      )
    ).toEqual([]);
    expect(
      SECRET_HUB_WRITE_PATHS.filter(
        (p) => !hubServed.some((h) => h.door.split(" ")[1] === p)
      )
    ).toEqual([]);
  });
});
