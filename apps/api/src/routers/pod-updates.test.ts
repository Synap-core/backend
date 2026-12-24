/**
 * `/api/pod-updates/*` through the REAL router with fake stores.
 */
import { describe, expect, it } from "vitest";
import type { MiddlewareHandler } from "hono";
import { createPodUpdatesRouter, type PodUpdatesDeps } from "./pod-updates.js";
import type { PodUpdateSettings } from "../pod-updates/index.js";

function harness(opts: {
  admin: boolean;
  stored?: unknown;
  readFails?: boolean;
  hostWriteFails?: boolean;
  /** undefined: the dep is absent. */
  cpLinked?: boolean | "throws";
}) {
  let stored: unknown = opts.stored;
  const writes: PodUpdateSettings[] = [];
  const audits: string[] = [];
  /** Every DB write and host-file write, in order. */
  const order: string[] = [];
  const hostWrites: unknown[] = [];
  const warnings: string[] = [];
  const auth: MiddlewareHandler = async (c, next) => {
    c.set("userId" as never, "kratos-1" as never);
    await next();
  };
  const deps: PodUpdatesDeps = {
    authenticate: [auth],
    resolveUserId: async () => "user-1",
    isPodAdmin: async () => opts.admin,
    readSettingsRaw: async () => {
      if (opts.readFails) throw new Error("db down");
      return stored;
    },
    writeSettings: async (next) => {
      order.push("db");
      writes.push(next);
      stored = next;
    },
    readCpLinked:
      opts.cpLinked === undefined
        ? undefined
        : async () => {
            if (opts.cpLinked === "throws") throw new Error("db down");
            return opts.cpLinked;
          },
    readLastUpdate: async () => ({ read: "absent" }),
    readHostAutoUpdate: async () => ({ read: "absent" }),
    writeHostSetting: async (setting) => {
      order.push("host");
      if (opts.hostWriteFails) throw new Error("EROFS: read-only file system");
      hostWrites.push(setting);
    },
    warn: (_obj, msg) => {
      warnings.push(msg);
    },
    audit: async (e) => {
      audits.push(e.change);
    },
  };
  return {
    app: createPodUpdatesRouter(deps),
    writes,
    audits,
    order,
    hostWrites,
    warnings,
  };
}

const put = (body: unknown) => ({
  method: "PUT",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

describe("GET /", () => {
  it("a fresh pod reads auto ON", async () => {
    const { app } = harness({ admin: false });
    const res = await app.request("/");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      settings: PodUpdateSettings;
      canEdit: boolean;
    };
    expect(body.settings.auto).toBe(true);
    expect(body.canEdit).toBe(false);
  });
  // Catches: pod admin promising "your operator is notified" on a pod with no
  // Control Plane link (nobody polls it), or on a failed read.
  it("cpLinked is true only when the pod has a CP link", async () => {
    const read = async (cpLinked: boolean | "throws" | undefined) => {
      const { app } = harness({ admin: false, cpLinked });
      return ((await (await app.request("/")).json()) as { cpLinked: boolean })
        .cpLinked;
    };
    expect(await read(true)).toBe(true);
    expect(await read(false)).toBe(false);
    expect(await read("throws")).toBe(false);
    expect(await read(undefined)).toBe(false);
  });
  // Catches: a failed read rendered as the calm default.
  it("a failed settings read is a 503", async () => {
    const { app } = harness({ admin: true, readFails: true });
    expect((await app.request("/")).status).toBe(503);
  });
});

describe("PUT /settings", () => {
  // Catches: any pod member turning off the owner's updates.
  it("refuses a non-admin", async () => {
    const { app, writes } = harness({ admin: false });
    expect((await app.request("/settings", put({ auto: false }))).status).toBe(
      403
    );
    expect(writes).toHaveLength(0);
  });

  it("an admin turns auto off; the FULL setting is stored and audited", async () => {
    const { app, writes, audits } = harness({ admin: true });
    const res = await app.request("/settings", put({ auto: false }));
    expect(res.status).toBe(200);
    expect(writes).toEqual([{ auto: false, channel: "stable" }]);
    expect(audits).toEqual(["pod_updates.settings_changed"]);
    const body = (await res.json()) as {
      settings: PodUpdateSettings & { explicit: boolean };
    };
    expect(body.settings).toEqual({
      auto: false,
      channel: "stable",
      explicit: true,
    });
  });

  // Catches: a channel-only patch resetting a stored auto:false back to the default.
  it("a partial patch keeps the other stored field", async () => {
    const { app, writes } = harness({
      admin: true,
      stored: { auto: false, channel: "stable" },
    });
    await app.request("/settings", put({ channel: "fast" }));
    expect(writes).toEqual([{ auto: false, channel: "fast" }]);
  });

  it("refuses a malformed body", async () => {
    const { app } = harness({ admin: true });
    expect((await app.request("/settings", put({ auto: "no" }))).status).toBe(
      400
    );
  });
});

describe("PUT /settings → the host's setting file (founder, 11 Dec 2026)", () => {
  // Catches: the host file written before (or instead of) the DB, or a
  // partial patch reaching the host as a partial file.
  it("writes the FULL stored setting, marked explicit, after the DB write", async () => {
    const { app, order, hostWrites } = harness({
      admin: true,
      stored: { auto: false, channel: "stable" },
    });
    const res = await app.request("/settings", put({ channel: "fast" }));
    expect(res.status).toBe(200);
    expect(order).toEqual(["db", "host"]);
    expect(hostWrites).toEqual([
      { auto: false, channel: "fast", explicit: true },
    ]);
  });

  // Catches: a host that cannot be written (old compose, folder not yet
  // given to the backend) failing the owner's save. The DB is the truth.
  it("a failing host write still answers 200, with the DB updated and a warning", async () => {
    const { app, writes, warnings, audits } = harness({
      admin: true,
      hostWriteFails: true,
    });
    const res = await app.request("/settings", put({ auto: false }));
    expect(res.status).toBe(200);
    expect(writes).toEqual([{ auto: false, channel: "stable" }]);
    expect(audits).toEqual(["pod_updates.settings_changed"]);
    expect(warnings).toHaveLength(1);
    const body = (await res.json()) as {
      settings: PodUpdateSettings & { explicit: boolean };
      host: { read: string };
    };
    expect(body.settings).toEqual({
      auto: false,
      channel: "stable",
      explicit: true,
    });
    expect(body.host).toEqual({ read: "absent" });
  });

  // A negative guard: each way a PUT is refused (not an admin, a malformed
  // body, a settings read that failed) answers its status and touches neither
  // the DB nor the host file. Its positive twin is the first test of this
  // block (an accepted PUT writes ["db", "host"] through the same harness),
  // so a harness that never records a host write cannot pass both.
  it.each([
    ["a non-admin", { admin: false }, { auto: false }, 403],
    ["a malformed body", { admin: true }, { auto: "no" }, 400],
    [
      "a failed settings read",
      { admin: true, readFails: true },
      { auto: false },
      503,
    ],
  ] as const)(
    "a refused PUT (%s) writes no host file",
    async (_why, opts, body, status) => {
      const { app, order, hostWrites, writes } = harness(opts);
      const res = await app.request("/settings", put(body));
      expect(res.status).toBe(status);
      expect(order).toEqual([]);
      expect(hostWrites).toEqual([]);
      expect(writes).toEqual([]);
    }
  );
});
