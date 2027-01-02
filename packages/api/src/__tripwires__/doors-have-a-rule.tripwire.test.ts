/**
 * TRIPWIRE: every door the pod serves has a rule, or sits on a list that only
 * shrinks ("one decision point", step 1).
 *
 * The doors are DERIVED from the served app (`access/door-inventory.ts`):
 * every action of `coreRouter` and of the Hub's own router, every route of
 * `hubProtocolRestApp`, every defined tool, every automation step kind, every
 * built-in reaction's effect. Never a text search.
 *
 * The list (`doors-without-rule.json`) is held EXACT both ways: a door with no
 * rule that is not on it is red, and so is a row whose door has a rule or is
 * gone. Each cap equals its list's length, so a removed row lowers the cap.
 *
 * The red cases run here on fixture doors added to the live ones, never on
 * production code.
 *
 * NOT COVERED (stated):
 *  - whether a written rule is TRUE (a door can declare the wrong record);
 *  - a swap: one row removed and another added keeps the length. The diff of
 *    the list shows it;
 *  - doors outside these six sets: the other Hono doors (`/api/files`,
 *    `/api/chat`, …) and live rooms;
 *  - a step kind other than an output has no place to write a rule yet; an
 *    effect states its rule in `services/reactions/effect-doors.ts` (none of
 *    the listed ones has): they stay listed.
 */
import { readFileSync } from "node:fs";
import { OpenAPIHono } from "@hono/zod-openapi";
import { describe, expect, it } from "vitest";
import {
  actionDoors,
  DOOR_KINDS,
  effectDoors,
  hubRouteDoors,
  servedDoors,
  toolDoor,
  type Door,
  type DoorKind,
} from "../access/door-inventory.js";
import {
  asksFirstOf,
  doorMeta,
  hubDoor,
  type DoorRule,
} from "../access/door-rule.js";
import { WRITE } from "../access/grant-door-fence.js";
import { coreRouter } from "../root.js";
import {
  mergeRouters,
  podAdminProcedure,
  protectedProcedure,
  router,
  workspaceProcedure,
} from "../trpc.js";

type List = Record<DoorKind, string[]>;

const LIST = JSON.parse(
  readFileSync(new URL("./doors-without-rule.json", import.meta.url), "utf8")
) as List;

/** The lists' sizes. Lower one when a row leaves; never raise it. */
const CAPS: Record<DoorKind, number> = {
  "app action": 1213,
  "hub action": 103,
  "hub route": 554,
  "ai tool": 126,
  "automation step": 37,
  "reaction effect": 33,
};

/** Doors with no rule and no row. */
function unlisted(doors: readonly Door[], list: List): string[] {
  const rows = new Set(DOOR_KINDS.flatMap((k) => list[k].map((n) => k + n)));
  return doors
    .filter((d) => !d.rule && !rows.has(d.kind + d.name))
    .map((d) => `${d.kind}: ${d.name}`);
}

/** Rows whose door has a rule, or is not served. */
function stale(doors: readonly Door[], list: List): string[] {
  const open = new Set(
    doors.filter((d) => !d.rule).map((d) => d.kind + d.name)
  );
  return DOOR_KINDS.flatMap((k) =>
    list[k].filter((n) => !open.has(k + n)).map((n) => `${k}: ${n}`)
  );
}

const doors = servedDoors();
const find = (from: readonly Door[], name: string) =>
  from.find((d) => d.name === name)!;

const RULE: DoorRule = {
  class: "governed",
  act: "record.change",
  target: { on: "row", table: "entities", field: "id" },
};

describe("tripwire: every door has a rule or is on the shrinking list", () => {
  it("sees every kind of door (non-vacuity)", () => {
    const least: Record<DoorKind, number> = {
      "app action": 1200,
      "hub action": 90,
      "hub route": 500,
      "ai tool": 120,
      "automation step": 30,
      "reaction effect": 25,
    };
    for (const kind of DOOR_KINDS)
      expect(
        doors.filter((d) => d.kind === kind).length,
        kind
      ).toBeGreaterThanOrEqual(least[kind]);
    for (const name of [
      "proposals.batchApprove",
      "entities.createEntity",
      "POST /capture/graph",
      "synap_update_entity",
      "output:entity_update",
      "roll_up",
    ])
      expect(find(doors, name), name).toBeDefined();
  });

  it("a door with no rule is on the list", () => {
    expect(
      unlisted(doors, LIST),
      "Write the rule beside the door (access/door-rule.ts: doorMeta, hubDoor or defineTool's `door`). The list takes no new row."
    ).toEqual([]);
  });

  it("a door that has a rule, or is gone, is not on the list", () => {
    expect(
      stale(doors, LIST),
      "Delete the row from doors-without-rule.json and lower its cap here."
    ).toEqual([]);
  });

  it("the list only shrinks", () => {
    for (const kind of DOOR_KINDS) {
      expect(LIST[kind].length, kind).toBe(CAPS[kind]);
      expect(new Set(LIST[kind]).size, kind).toBe(LIST[kind].length);
    }
  });

  it("control: an added door with no rule is red, one with a rule is not", () => {
    const withAdded = mergeRouters(
      coreRouter,
      router({
        zzDoor: router({
          bare: protectedProcedure.mutation(() => null),
          ruled: protectedProcedure.meta(doorMeta(RULE)).mutation(() => null),
        }),
      })
    );
    expect(unlisted(actionDoors(withAdded, "app action"), LIST)).toEqual([
      "app action: zzDoor.bare",
    ]);
  });

  it("control: a reaction effect with a rule is not without one; with neither rule nor row it is red", () => {
    const got = effectDoors({ zzRuled: RULE }, [
      "zzRuled",
      "zzBare",
      "roll_up",
    ]);
    expect(find(got, "zzRuled")).toMatchObject({ from: "written", rule: RULE });
    expect(unlisted(got, LIST)).toEqual(["reaction effect: zzBare"]);
    // A listed effect that gains a rule must leave the list.
    const others = doors.filter(
      (d) => !(d.kind === "reaction effect" && d.name === "roll_up")
    );
    expect(
      stale([...others, ...effectDoors({ roll_up: RULE }, ["roll_up"])], LIST)
    ).toEqual(["reaction effect: roll_up"]);
  });

  it("control: a row whose door has a rule, or is gone, is red", () => {
    const ruled = doors.find((d) => d.kind === "app action" && d.rule)!;
    expect(
      stale(doors, {
        ...LIST,
        "app action": [...LIST["app action"], ruled.name, "zzDoor.gone"],
      })
    ).toEqual([`app action: ${ruled.name}`, "app action: zzDoor.gone"]);
  });
});

describe("the defaults: a rule only when the whole of it is known", () => {
  it("app actions: an admin read that takes no input, nothing else", () => {
    const input = (v: unknown) => v as { id: string };
    const got = actionDoors(
      router({
        adminRead: podAdminProcedure.query(() => null),
        adminReadOne: podAdminProcedure.input(input).query(() => null),
        adminChecked: podAdminProcedure.use((o) => o.next()).query(() => null),
        adminWrite: podAdminProcedure.mutation(() => null),
        spaceRead: workspaceProcedure.query(() => null),
        signedIn: protectedProcedure.mutation(() => null),
      }),
      "app action"
    );
    expect(got.filter((d) => d.rule).map((d) => d.name)).toEqual(["adminRead"]);
    expect(find(got, "adminRead")).toMatchObject({
      from: "derived",
      key: "none",
      rule: { class: "admin", target: { on: "pod" }, asksFirst: "go ahead" },
    });
    // What is known without a rule is still said.
    expect(find(got, "adminReadOne")).toMatchObject({
      base: "podAdminProcedure",
      class: "admin",
    });
    expect(find(got, "spaceRead")).toMatchObject({
      base: "workspaceProcedure",
      class: "read",
    });
    expect(find(got, "signedIn").class).toBeUndefined();
  });

  it("an action a key reaches carries the fence's own class", () => {
    expect(find(doors, "services.register")).toMatchObject({
      kind: "hub action",
      key: "owner_wide",
      base: "apiKeyProcedure",
    });
  });

  it("the calendar feed: its token read takes no sign-in, its rotation does", () => {
    expect(find(doors, "GET /calendar/feed/{token}").key).toBe("none");
    expect(find(doors, "POST /calendar/feed/rotate").key).toBe(
      find(doors, "POST /calendar/feed").key
    );
  });

  it("Hub routes: an address that names one space; never one with no sign-in", () => {
    const app = new OpenAPIHono();
    app.get("/workspaces/:workspaceId/digest", (c) => c.text("ok"));
    app.post("/workspaces/:workspaceId/purge", (c) => c.text("ok"));
    app.patch("/workspaces/:workspaceId", (c) => c.text("ok"));
    app.get("/entities/:id", (c) => c.text("ok"));
    app.get("/health", (c) => c.text("ok"));
    const slice = new OpenAPIHono();
    slice.post("/zz/:id", hubDoor(RULE), (c) => c.text("ok"));
    app.route("/", slice);
    const got = hubRouteDoors(app);
    const space = { on: "space", field: "workspaceId" };
    expect(find(got, "GET /workspaces/{workspaceId}/digest").rule).toEqual({
      class: "read",
      target: space,
    });
    expect(find(got, "POST /workspaces/{workspaceId}/purge").rule).toEqual({
      class: "person-only",
      target: space,
    });
    expect(find(got, "PATCH /workspaces/{workspaceId}").rule).toBeNull();
    expect(find(got, "GET /entities/{id}")).toMatchObject({
      rule: null,
      class: "read",
    });
    expect(find(got, "GET /health")).toMatchObject({ rule: null, key: "none" });
    expect(find(got, "GET /health").class).toBeUndefined();
    // A rule written in the registration, through a mounted slice.
    expect(find(got, "POST /zz/{id}")).toMatchObject({
      from: "written",
      rule: RULE,
    });
  });

  it("a Hub route's rule changes nothing the route answers", async () => {
    const app = new OpenAPIHono();
    app.post("/zz", hubDoor(RULE), (c) => c.text("done", 201));
    const res = await app.request("/zz", { method: "POST" });
    expect([res.status, await res.text()]).toEqual([201, "done"]);
  });

  it("AI tools: the governed act is reported, a rule is only ever written", () => {
    const tool = {
      name: "zz_tool",
      access: WRITE,
      brief: {
        governance: { subjectType: "entity", action: "update" },
        postureSlug: null,
      },
    };
    expect(toolDoor(tool)).toEqual({
      kind: "ai tool",
      name: "zz_tool",
      key: "write",
      class: "governed",
      governs: "entity.update",
      rule: null,
      from: null,
    });
    expect(toolDoor({ ...tool, door: RULE })).toMatchObject({
      from: "written",
      rule: RULE,
    });
  });

  it("in a session that asks first, the class answers unless the door does", () => {
    const own = { on: "own" } as const;
    expect(asksFirstOf(RULE)).toBe("propose");
    expect(asksFirstOf({ class: "read", target: own })).toBe("go ahead");
    expect(asksFirstOf({ class: "bookkeeping", target: own })).toBe("go ahead");
    expect(asksFirstOf({ class: "person-only", target: own })).toBe("refuse");
    expect(
      asksFirstOf({ class: "open", reason: "a public form", target: own })
    ).toBe("refuse");
    expect(asksFirstOf({ ...RULE, asksFirst: "refuse" })).toBe("refuse");
  });
});
