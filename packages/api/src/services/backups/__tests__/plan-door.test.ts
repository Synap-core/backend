/**
 * The backup plan door (W2a; design 427051bd §1.3, decision D2).
 *
 * Rows, each ruling out a wrong outcome:
 *  - nothing saved: the default plan names every place the host reported
 *    (rules out "a fresh pod reads as copying nowhere");
 *  - the host never reported: no places, said as `base: null`; an unreadable
 *    report fails the read (rules out "unreadable reads as no places");
 *  - a weakening move is never applied on the first ask: confirm_required
 *    with the moves, even on a fresh sign-in (rules out "turned off without
 *    its consequence said");
 *  - confirmed on a stale sign-in: reauth_required, nothing written (rules out
 *    "turned off silently"); confirmed 5 minutes after a sign-in: applies;
 *  - a cadence change never needs either (rules out "every save asks");
 *  - a place the host does not have is refused (rules out "a plan the host
 *    cannot keep");
 *  - the host file fails: nothing stored; the store fails: the host file goes
 *    back to the previous plan (rules out "the loop follows a plan the page
 *    does not show").
 */
import { describe, expect, it } from "vitest";
import {
  PlanRefusal,
  addDestination,
  requestCopyNow,
  readPlan,
  savePlan,
  type PlanDoorDeps,
} from "../plan-door.js";
import {
  parseBackupBase,
  renderHostPlan,
  weakeningMoves,
  type BackupAddedDestination,
  type BackupPlan,
} from "../plan.js";
import { readBackupBase, readDestinationResults } from "../plan-files.js";

const NOW = new Date("2026-12-08T12:00:00Z");
const minutesAgo = (m: number) =>
  new Date(NOW.getTime() - m * 60_000).toISOString();
const BASE = {
  sampledAt: "2026-12-08T11:00:00Z",
  destinations: [
    { id: "offsite", kind: "synap" as const, display: "b2:bucket:pods/p1" },
  ],
};

function harness(
  over: Partial<PlanDoorDeps> & { stored?: unknown; added?: unknown } = {}
): PlanDoorDeps & {
  host: BackupPlan[];
  hostAdded: BackupAddedDestination[][];
  storedWrites: BackupPlan[];
  addedWrites: BackupAddedDestination[][];
  credentials: Array<{ name: string; value: string; userId: string }>;
  runNow: unknown[];
} {
  const host: BackupPlan[] = [];
  const hostAdded: BackupAddedDestination[][] = [];
  const storedWrites: BackupPlan[] = [];
  const addedWrites: BackupAddedDestination[][] = [];
  const credentials: Array<{ name: string; value: string; userId: string }> =
    [];
  const runNow: unknown[] = [];
  let n = 0;
  return {
    host,
    hostAdded,
    storedWrites,
    addedWrites,
    credentials,
    runNow,
    readBase: async () => ({ read: "ok", base: BASE }),
    readStored: async () => over.stored ?? null,
    writeStored: async (p) => {
      storedWrites.push(p);
    },
    writeHostPlan: async (p, a) => {
      host.push(p);
      hostAdded.push(a);
    },
    readAdded: async () => over.added ?? null,
    writeAdded: async (list) => {
      addedWrites.push(list);
    },
    storeCredential: async (c) => {
      credentials.push(c);
      return "vault://11111111-2222-3333-4444-555555555555";
    },
    readResults: async () => ({ read: "absent" }),
    writeRunNow: async (r) => {
      runNow.push(r);
    },
    newId: () => `d-0000000${++n}`,
    now: () => NOW,
    ...over,
  };
}

const fresh = { authenticated_at: minutesAgo(5) };
const stale = { authenticated_at: minutesAgo(40) };

async function refusal(p: Promise<unknown>): Promise<PlanRefusal> {
  try {
    await p;
  } catch (err) {
    if (err instanceof PlanRefusal) return err;
    throw err;
  }
  throw new Error("expected a refusal");
}

describe("backup plan door", () => {
  // Decision D7 (founder, 10 Dec 2026): every 6 h by default; hourly stays a
  // choice, and a saved plan keeps its cadence.
  it("nothing saved: the default copies the database every 6 h and files with it, to every place the host has", async () => {
    const v = await readPlan(harness());
    expect(v.source).toBe("default");
    expect(v.plan.enabled).toBe(true);
    expect(v.plan.database).toEqual({
      enabled: true,
      everyMinutes: 360,
      destinations: ["offsite"],
      added: [],
    });
    expect(v.plan.files).toEqual({
      enabled: true,
      destinations: ["offsite"],
      added: [],
    });
  });

  it("a host that never reported: the places are unknown (null), never none; an unreadable report fails the read", async () => {
    const absent = await readPlan(
      harness({ readBase: async () => ({ read: "absent" }) })
    );
    expect(absent.base).toBeNull();
    expect(absent.placesKnown).toBe(false);
    expect(absent.plan.database.destinations).toBeNull();
    expect(absent.plan.files.destinations).toBeNull();
    const err = await refusal(
      readPlan(
        harness({
          readBase: async () => ({ read: "unreadable", detail: "EACCES" }),
        })
      )
    );
    expect(err.code).toBe("base_unreadable");
  });

  it("no base.json: a save keeps the places, never turns off-site copies off, and says unknown (finding cfb51850)", async () => {
    const h = harness({ readBase: async () => ({ read: "absent" }) });
    const { plan } = await readPlan(h);
    // A page that drew "no places" sends empty lists: they are not taken.
    const sent = {
      ...plan,
      database: {
        ...plan.database,
        everyMinutes: 360 as const,
        destinations: [],
      },
      files: { ...plan.files, destinations: [] },
    };
    const r = await savePlan(sent, false, stale, h);
    expect(r.moves).toEqual([]);
    expect(r.placesKnown).toBe(false);
    expect(r.plan.database.destinations).toBeNull();
    expect(h.storedWrites[0].database.everyMinutes).toBe(360);
    expect(renderHostPlan(h.host[0], NOW).database.offsite).toBeNull();
    expect(renderHostPlan(h.host[0], NOW).files.offsite).toBeNull();

    // A plan saved while the vault was known keeps it when base.json goes.
    const kept = harness({
      readBase: async () => ({ read: "absent" }),
      stored: {
        version: 1,
        enabled: true,
        database: {
          enabled: true,
          everyMinutes: 60,
          destinations: ["offsite"],
        },
        files: { enabled: true, destinations: ["offsite"] },
        drill: { everyDays: 7 },
      },
    });
    const cur = (await readPlan(kept)).plan;
    await savePlan(
      {
        ...cur,
        database: { ...cur.database, destinations: [] },
        files: { ...cur.files, destinations: [] },
      },
      false,
      stale,
      kept
    );
    expect(kept.storedWrites[0].database.destinations).toEqual(["offsite"]);
    expect(renderHostPlan(kept.host[0], NOW).database.offsite).toBe(true);
  });

  it("a scope saved while the places were unknown takes every place once the host reports", async () => {
    const v = await readPlan(
      harness({
        stored: {
          version: 1,
          enabled: true,
          database: { enabled: true, everyMinutes: 60, destinations: null },
          files: { enabled: true, destinations: null },
          drill: { everyDays: 7 },
        },
      })
    );
    expect(v.placesKnown).toBe(true);
    expect(v.plan.database.destinations).toEqual(["offsite"]);
  });

  it("a weakening move is first answered confirm_required, with the moves, even on a fresh sign-in; nothing is written", async () => {
    const h = harness();
    const { plan } = await readPlan(h);
    const off = { ...plan, files: { ...plan.files, enabled: false } };
    const first = await refusal(savePlan(off, false, fresh, h));
    expect(first.code).toBe("confirm_required");
    expect(first.moves).toEqual(["files_off"]);
    expect(first.reauth).toBe(false);
    const staleFirst = await refusal(savePlan(off, false, stale, h));
    expect(staleFirst.reauth).toBe(true);
    expect(h.host).toEqual([]);
    expect(h.storedWrites).toEqual([]);
  });

  it("confirmed with a sign-in older than 15 minutes: reauth_required, nothing written; a key is never a fresh sign-in", async () => {
    const h = harness();
    const { plan } = await readPlan(h);
    const err = await refusal(
      savePlan(
        { ...plan, files: { ...plan.files, enabled: false } },
        true,
        stale,
        h
      )
    );
    expect(err.code).toBe("reauth_required");
    expect(err.moves).toEqual(["files_off"]);
    const keyErr = await refusal(
      savePlan({ ...plan, enabled: false }, true, null, h)
    );
    expect(keyErr.code).toBe("reauth_required");
    expect(keyErr.moves).toEqual(["backups_off"]);
    expect(h.host).toEqual([]);
    expect(h.storedWrites).toEqual([]);
  });

  it("confirmed, signed in 5 minutes ago: applies, host file then the store", async () => {
    const h = harness();
    const { plan } = await readPlan(h);
    const next = { ...plan, files: { ...plan.files, enabled: false } };
    const r = await savePlan(next, true, fresh, h);
    expect(r.moves).toEqual(["files_off"]);
    expect(h.host).toEqual([next]);
    expect(h.storedWrites).toEqual([next]);
  });

  it("a cadence change is not weakening: it applies on a stale sign-in", async () => {
    const h = harness();
    const { plan } = await readPlan(h);
    const next = {
      ...plan,
      database: { ...plan.database, everyMinutes: 1440 as const },
    };
    const r = await savePlan(next, false, stale, h);
    expect(r.moves).toEqual([]);
    expect(h.storedWrites).toEqual([next]);
  });

  it("removing the last off-host place from the database is weakening", () => {
    const base: BackupPlan = {
      version: 1,
      enabled: true,
      database: {
        enabled: true,
        everyMinutes: 60,
        destinations: ["offsite"],
        added: [],
      },
      files: { enabled: true, destinations: ["offsite"], added: [] },
      drill: { everyDays: 7 },
    };
    expect(
      weakeningMoves(base, {
        ...base,
        database: { ...base.database, destinations: [] },
      })
    ).toEqual(["database_last_offsite_removed"]);
  });

  it("a place the host does not have is refused; files cannot ride a database that is off", async () => {
    const h = harness();
    const { plan } = await readPlan(h);
    const unknown = await refusal(
      savePlan(
        { ...plan, files: { ...plan.files, destinations: ["nas"] } },
        true,
        fresh,
        h
      )
    );
    expect(unknown.code).toBe("unknown_destination");
    const orphan = await refusal(
      savePlan(
        { ...plan, database: { ...plan.database, enabled: false } },
        true,
        fresh,
        h
      )
    );
    expect(orphan.code).toBe("files_need_database");
    expect(h.storedWrites).toEqual([]);
  });

  it("host file fails: nothing stored; store fails: the host file is put back to the previous plan", async () => {
    const failHost = harness({
      writeHostPlan: async () => {
        throw Object.assign(new Error("EACCES"), { code: "EACCES" });
      },
    });
    const { plan } = await readPlan(failHost);
    const slower = {
      ...plan,
      database: { ...plan.database, everyMinutes: 360 as const },
    };
    expect((await refusal(savePlan(slower, false, fresh, failHost))).code).toBe(
      "host_write_failed"
    );
    expect(failHost.storedWrites).toEqual([]);

    const failStore = harness({
      writeStored: async () => {
        throw new Error("db down");
      },
    });
    expect(
      (await refusal(savePlan(slower, false, fresh, failStore))).code
    ).toBe("store_write_failed");
    expect(failStore.host).toEqual([slower, plan]);
  });

  it("a saved plan that is not one reads as the default, said by source", async () => {
    const v = await readPlan(harness({ stored: { version: 2 } }));
    expect(v.source).toBe("default");
  });
});

describe("the host files", () => {
  it("the host plan says what the loop acts on, in its units", () => {
    expect(
      renderHostPlan(
        {
          version: 1,
          enabled: true,
          database: {
            enabled: true,
            everyMinutes: 360,
            destinations: [],
            added: [],
          },
          files: { enabled: false, destinations: ["offsite"], added: [] },
          drill: { everyDays: 14 },
        },
        NOW
      )
    ).toEqual({
      version: 1,
      writtenAt: NOW.toISOString(),
      enabled: true,
      database: { enabled: true, everySeconds: 21_600, offsite: false },
      files: { enabled: false, offsite: true },
      drill: { everySeconds: 1_209_600 },
      repositories: [],
    });
  });

  it("base.json: absent, unreadable and malformed are told apart", async () => {
    const enoent = Object.assign(new Error("x"), { code: "ENOENT" });
    expect(
      (
        await readBackupBase("/x", async () => {
          throw enoent;
        })
      ).read
    ).toBe("absent");
    expect((await readBackupBase("/x", async () => "{nope")).read).toBe(
      "unreadable"
    );
    const ok = await readBackupBase("/x", async () =>
      JSON.stringify({ version: 1, ...BASE })
    );
    expect(ok).toEqual({ read: "ok", base: BASE });
    expect(
      parseBackupBase({
        version: 1,
        sampledAt: BASE.sampledAt,
        destinations: [{ id: "../x", kind: "synap" }],
      })
    ).toBeNull();
  });
});

describe("adding a destination (W2b)", () => {
  const R2 = {
    kind: "s3" as const,
    endpoint: "https://acc.r2.cloudflarestorage.com",
    bucket: "pod-backups",
    prefix: "pod",
    region: null,
    accessKeyId: "AK1",
    secretAccessKey: "SK1",
  };

  // Catches: a secret in settings, a plan the host never learns, a stale
  // sign-in asked for a strengthening move.
  it("the key goes to the vault, the destination beside the plan (no secret), every scope that is on copies to it; no fresh sign-in", async () => {
    const h = harness();
    const r = await addDestination(
      { name: "Cloudflare R2", destination: R2 },
      "user-1",
      h
    );
    expect(r.id).toBe("d-00000001");
    expect(h.credentials).toEqual([
      {
        name: "Backups: Cloudflare R2",
        value: JSON.stringify({
          AWS_ACCESS_KEY_ID: "AK1",
          AWS_SECRET_ACCESS_KEY: "SK1",
        }),
        userId: "user-1",
      },
    ]);
    const kept = h.addedWrites[0];
    expect(kept).toEqual([
      {
        id: "d-00000001",
        kind: "s3",
        name: "Cloudflare R2",
        repository: "s3:https://acc.r2.cloudflarestorage.com/pod-backups/pod",
        credentialRef: "vault://11111111-2222-3333-4444-555555555555",
        addedBy: "user-1",
        addedAt: NOW.toISOString(),
      },
    ]);
    expect(JSON.stringify(kept)).not.toContain("SK1");
    expect(h.storedWrites[0].database.added).toEqual(["d-00000001"]);
    expect(h.storedWrites[0].files.added).toEqual(["d-00000001"]);
    expect(h.hostAdded[0]).toEqual(kept);
    // What a page sees: no credential reference.
    expect(r.added).toEqual([
      {
        id: "d-00000001",
        kind: "s3",
        name: "Cloudflare R2",
        repository: "s3:https://acc.r2.cloudflarestorage.com/pod-backups/pod",
        addedAt: NOW.toISOString(),
      },
    ]);
  });

  it("a scope that is off does not get it; the host plan copies only the database's places, files where files are on", () => {
    const plan: BackupPlan = {
      version: 1,
      enabled: true,
      database: {
        enabled: true,
        everyMinutes: 60,
        destinations: [],
        added: ["d-00000001", "d-00000002"],
      },
      files: { enabled: true, destinations: [], added: ["d-00000002"] },
      drill: { everyDays: 7 },
    };
    const env = { AWS_ACCESS_KEY_ID: "AK" };
    expect(
      renderHostPlan(plan, NOW, [
        { id: "d-00000001", repository: "s3:x", env },
        { id: "d-00000002", repository: "rest:y", env },
        { id: "d-00000003", repository: "rest:z", env },
      ]).repositories
    ).toEqual([
      { id: "d-00000001", repository: "s3:x", env, files: false },
      { id: "d-00000002", repository: "rest:y", env, files: true },
    ]);
    expect(
      renderHostPlan(
        { ...plan, database: { ...plan.database, enabled: false } },
        NOW,
        [{ id: "d-00000001", repository: "s3:x", env }]
      ).repositories
    ).toEqual([]);
  });

  it("a host file that cannot be written leaves nothing kept: the destination is taken back", async () => {
    const h = harness({
      writeHostPlan: async () => {
        throw new Error("EACCES");
      },
    });
    const err = await refusal(
      addDestination({ name: "R2", destination: R2 }, "user-1", h)
    );
    expect(err.code).toBe("host_write_failed");
    expect(h.addedWrites).toEqual([
      [expect.objectContaining({ id: "d-00000001" })],
      [],
    ]);
    expect(h.storedWrites).toEqual([]);
  });

  it("a vault that refuses: nothing kept, said as credential_failed", async () => {
    const h = harness({
      storeCredential: async () => {
        throw new Error("no vault");
      },
    });
    expect(
      (await refusal(addDestination({ name: "R2", destination: R2 }, "u", h)))
        .code
    ).toBe("credential_failed");
    expect(h.addedWrites).toEqual([]);
  });

  it("an added place a page sends that the pod does not hold is refused; removing the last added place is weakening", async () => {
    const h = harness();
    const { plan } = await readPlan(h);
    expect(
      (
        await refusal(
          savePlan(
            { ...plan, files: { ...plan.files, added: ["d-0000beef"] } },
            false,
            fresh,
            h
          )
        )
      ).code
    ).toBe("unknown_destination");
    const before: BackupPlan = {
      ...plan,
      database: { ...plan.database, destinations: [], added: ["d-00000001"] },
    };
    expect(
      weakeningMoves(before, {
        ...before,
        database: { ...before.database, added: [] },
      })
    ).toEqual(["database_last_offsite_removed"]);
  });

  it("make the first copy: a run-now request for the loop; one that cannot be written is said", async () => {
    const h = harness();
    expect(await requestCopyNow("user-1", h)).toEqual({
      requestedAt: NOW.toISOString(),
    });
    expect(h.runNow).toEqual([
      {
        id: "d-00000001",
        requestedBy: "user-1",
        requestedAt: NOW.toISOString(),
      },
    ]);
    const bad = harness({
      writeRunNow: async () => {
        throw new Error("EACCES");
      },
    });
    expect((await refusal(requestCopyNow("u", bad))).code).toBe(
      "run_request_failed"
    );
  });

  it("results.json: each destination's last push; absent is {} (none yet), unreadable is null (said)", async () => {
    const ok = await readDestinationResults("/x", async () =>
      JSON.stringify({
        version: 1,
        destinations: {
          "d-00000001": {
            at: "2026-12-10T01:00:00Z",
            status: "ok",
            snapshot: "abc",
            detail: null,
          },
          "d-00000002": { at: "x", status: "weird" },
        },
      })
    );
    expect(ok).toEqual({
      read: "ok",
      results: {
        "d-00000001": {
          at: "2026-12-10T01:00:00Z",
          status: "ok",
          snapshot: "abc",
          detail: null,
        },
      },
    });
    const absent = await readPlan(harness());
    expect(absent.results).toEqual({});
    const unreadable = await readPlan(
      harness({
        readResults: async () => ({ read: "unreadable", detail: "EACCES" }),
      })
    );
    expect(unreadable.results).toBeNull();
  });
});
