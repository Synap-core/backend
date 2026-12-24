/**
 * `number.claim` through its registered handler, on a REAL Postgres with real
 * connections: PGlite has one connection, so its transactions take turns and
 * it cannot show two claims at once.
 *
 *   - two claims proven to be in flight together (both wait on the series'
 *     lock, held by a third connection) get two different numbers;
 *   - a burst of claims gets as many numbers, with none repeated or skipped;
 *   - the rules: the floor, the same work asking again, versions, refusals.
 *
 * Needs a live Postgres: probed once, reported SKIPPED (never passed) when
 * there is none.
 *
 * Negative control: drop the `pg_advisory_xact_lock` line in
 * `claim-number.ts` and the first case goes red (nobody waits).
 */
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { sql } from "@synap/database";
import { BUILTIN_VERBS } from "../capabilities/builtin-verbs.js";
import type { ClaimedNumber } from "./claim-number.js";

const dbAvailable = await sql`select 1`.then(
  () => true,
  () => false
);

const RUN = randomUUID().slice(0, 8);
const series = (name: string) => `test-${RUN}:${name}`;

const claim = (params: Record<string, unknown>, sessionId?: string) =>
  BUILTIN_VERBS["number.claim"]!(params, {
    userId: `user-${RUN}`,
    workspaceId: null,
    agentUserId: `agent-${RUN}`,
    sessionId: sessionId ?? null,
  }) as Promise<ClaimedNumber>;

/** Hold the series' lock on another connection until `n` claims wait for it. */
async function releasedTogether<T>(
  name: string,
  n: number,
  start: () => Promise<T>
): Promise<T> {
  const holder = await sql.reserve();
  let started: Promise<T> | undefined;
  try {
    await holder`begin`;
    await holder`select pg_advisory_xact_lock(hashtext(${`number.claim:${name}`}))`;
    const [me] = await holder<
      { pid: number }[]
    >`select pg_backend_pid() as pid`;
    started = start();
    // Handled below; a refusal while we poll must not be an unhandled one.
    started.catch(() => {});
    let waiting = 0;
    for (let i = 0; i < 200 && waiting < n; i++) {
      await new Promise((done) => setTimeout(done, 25));
      const [row] = await sql<{ n: number }[]>`
        select count(*)::int as n from pg_stat_activity
         where ${me!.pid}::int = any(pg_blocking_pids(pid))`;
      waiting = row!.n;
    }
    expect(waiting, "claims waiting on the lock at once").toBe(n);
  } finally {
    await holder`rollback`;
    holder.release();
  }
  return started!;
}

// Never gated: the probe ran, so the skips below are honest.
describe("number.claim: live-PG gate", () => {
  it("probed the database", () => {
    expect(typeof dbAvailable).toBe("boolean");
  });
});

describe.skipIf(!dbAvailable)("number.claim (live pool)", () => {
  afterAll(async () => {
    await sql`delete from config_settings where key like ${`number.claim:test-${RUN}:%`}`;
  });

  it("two sessions claiming at the same moment get different numbers", async () => {
    const s = series("migration");
    const got = await releasedTogether(s, 2, () =>
      Promise.all([
        claim({ series: s, for: "branch-a", floor: "0574" }, randomUUID()),
        claim({ series: s, for: "branch-b", floor: "0574" }, randomUUID()),
      ])
    );
    expect(got.map((c) => c.value).sort()).toEqual(["0575", "0576"]);
    expect(got.map((c) => c.alreadyClaimed)).toEqual([false, false]);
  });

  it("a burst of 20 claims hands out 20 numbers, none twice", async () => {
    const s = series("burst");
    const got = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        claim({ series: s, for: `work-${i}`, floor: "9" })
      )
    );
    expect(got.map((c) => Number(c.value)).sort((a, b) => a - b)).toEqual(
      Array.from({ length: 20 }, (_, i) => 10 + i)
    );
  });

  it("the same work asking twice at once holds ONE number", async () => {
    const s = series("retry");
    const ask = { series: s, for: "branch-a", floor: "3" };
    const got = await Promise.all([claim(ask), claim(ask)]);
    expect(got.map((c) => c.value)).toEqual(["4", "4"]);
    expect(got.map((c) => c.alreadyClaimed).sort()).toEqual([false, true]);
  });

  it("a floor that reached the number means a new one; a stale floor never brings an old one back", async () => {
    const s = series("floor");
    const at = (floor: string, work = "a-1") =>
      claim({ series: s, for: work, floor }).then((c) => c.value);
    expect(await at("58")).toBe("59");
    expect(await at("60")).toBe("61");
    expect(await at("58")).toBe("61");
    expect(await at("58", "b-1")).toBe("62");
  });

  it("a revoked claim still counts: its number is not handed out again", async () => {
    const s = series("revoked");
    await claim({ series: s, for: "branch-a", floor: "1" });
    await sql`update config_settings set revoked_at = now() where key = ${`number.claim:${s}`}`;
    const next = await claim({ series: s, for: "branch-b", floor: "1" });
    expect(next).toMatchObject({ value: "3", firstInSeries: false });
  });

  it("versions go up by the part asked, compared as numbers", async () => {
    const s = series("version");
    const at = (work: string, bump: string) =>
      claim({ series: s, for: work, floor: "1.9.4", bump }).then(
        (c) => c.value
      );
    expect(await at("branch-a", "minor")).toBe("1.10.0");
    expect(await at("branch-b", "minor")).toBe("1.11.0");
    expect(await at("branch-c", "patch")).toBe("1.11.1");
    expect(await at("branch-d", "major")).toBe("2.0.0");
  });

  it("a series is one spelling, says when it is new, and keeps who claimed", async () => {
    const s = series("who");
    const sessionId = randomUUID();
    const first = await claim(
      { series: s.toUpperCase(), for: "branch-a", floor: 7 },
      sessionId
    );
    expect(first).toMatchObject({ series: s, value: "8", firstInSeries: true });
    const rows = await sql`
      select value, created_by, workspace_id from config_settings
       where key = ${`number.claim:${s}`}`;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      created_by: `user-${RUN}`,
      workspace_id: null,
      value: {
        value: "8",
        for: "branch-a",
        sessionId,
        agentUserId: `agent-${RUN}`,
      },
    });
  });

  it("refuses what it cannot number, and writes nothing", async () => {
    const s = series("refused");
    const ask = (more: Record<string, unknown>) =>
      claim({ series: s, for: "branch-a", ...more });
    await expect(ask({ floor: "1.2.3" })).rejects.toThrow(/needs `bump`/);
    await expect(ask({ floor: "4", bump: "minor" })).rejects.toThrow(
      /for versions/
    );
    await expect(ask({ floor: "1.2.3-rc.1" })).rejects.toThrow();
    await expect(ask({})).rejects.toThrow();
    expect(
      await sql`select 1 from config_settings where key = ${`number.claim:${s}`}`
    ).toHaveLength(0);
    await ask({ floor: "4" });
    await expect(ask({ floor: "1.2.3", bump: "minor" })).rejects.toThrow(
      /holds whole numbers/
    );
  });
});
