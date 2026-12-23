/**
 * Fixture tests for host-probe.mjs, no network and no real disk faults.
 * Run anywhere with node (no install): `node --test scripts/host-probe.test.mjs`.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  healthObservation,
  probeRootWritable,
  shouldPost,
  statusExtras,
} from "./host-probe.mjs";

const cfg = {
  host: "devbox",
  periodS: 120,
  heartbeatS: 300,
  graceS: 240,
  diskMinGb: 15,
};
const ok = {
  rootWritable: true,
  diskFreeGb: 80,
  load1: 0.5,
  maintenance: false,
};
const HB = 300_000;

test("healthy host", () => {
  const { data, type, subjectId } = healthObservation(ok, cfg);
  assert.equal(type, "host.health");
  assert.equal(subjectId, "devbox");
  assert.equal(data.healthy, true);
  assert.equal("reason" in data, false);
  assert.equal(data.periodS, 300); // the max gap between posts, not the tick
  assert.equal(data.graceS, 240);
});

test("unwritable root (mocked writer) is unhealthy", () => {
  const boom = () => {
    throw new Error("EROFS");
  };
  assert.equal(probeRootWritable("/", { open: boom }), false);
  const calls = [];
  assert.equal(
    probeRootWritable("/x", {
      open: () => 3,
      write: () => 2,
      sync: () => calls.push("fsync"),
      close: () => calls.push("close"),
      unlink: () => calls.push("unlink"),
    }),
    true
  );
  assert.deepEqual(calls, ["fsync", "close", "unlink"]);
  const { data } = healthObservation({ ...ok, rootWritable: false }, cfg);
  assert.equal(data.healthy, false);
  assert.match(data.reason, /root not writable/);
});

test("fsync failure counts as unwritable", () => {
  const closed = [];
  const r = probeRootWritable("/x", {
    open: () => 3,
    write: () => 2,
    sync: () => {
      throw new Error("EIO");
    },
    close: () => closed.push(1),
    unlink: () => {},
  });
  assert.equal(r, false);
  assert.equal(closed.length, 1);
});

test("low disk", () => {
  const { data } = healthObservation({ ...ok, diskFreeGb: 3 }, cfg);
  assert.equal(data.healthy, false);
  assert.match(data.reason, /disk free 3 GB < 15 GB/);
});

test("maintenance, and status extras", () => {
  const { data } = healthObservation(
    {
      ...ok,
      maintenance: true,
      ...statusExtras({ running: [1, 2], queued: 4 }),
    },
    cfg
  );
  assert.equal(data.healthy, false);
  assert.equal(data.reason, "maintenance");
  assert.equal(data.running, 2);
  assert.equal(data.queued, 4);
  assert.deepEqual(statusExtras(null), {});
});

test("statusExtras reads the real devbox-status shape", () => {
  assert.deepEqual(
    statusExtras({
      running: [{}, {}, {}],
      queued: { light: [{}, {}], heavy: [{}] },
      host: { maintenance: true },
    }),
    { running: 3, queued: 3, maintenance: true }
  );
  assert.deepEqual(
    statusExtras({
      queued: { light: [], heavy: [] },
      host: { maintenance: false },
    }),
    { queued: 0, maintenance: false }
  );
});

test("unchanged state is suppressed, a change posts", () => {
  const obs = healthObservation(ok, cfg);
  const prev = { healthy: true, reason: null, postedAt: 1_000_000 };
  assert.equal(shouldPost(prev, obs, 1_000_000 + 60_000, HB), false);
  const bad = healthObservation({ ...ok, diskFreeGb: 1 }, cfg);
  assert.equal(shouldPost(prev, bad, 1_000_000 + 60_000, HB), true);
  const bad2 = healthObservation(
    { ...ok, diskFreeGb: 1, maintenance: true },
    cfg
  );
  assert.equal(
    shouldPost(
      { healthy: false, reason: bad.data.reason, postedAt: 1_000_000 },
      bad2,
      1_000_001,
      HB
    ),
    true
  );
});

test("heartbeat due posts, first run posts", () => {
  const obs = healthObservation(ok, cfg);
  const prev = { healthy: true, reason: null, postedAt: 1_000_000 };
  assert.equal(shouldPost(prev, obs, 1_000_000 + HB, HB), true);
  assert.equal(shouldPost(null, obs, 1, HB), true);
});

test("a steady host never goes longer than the heartbeat between posts", () => {
  const obs = healthObservation(ok, cfg);
  const HB = 300_000;
  const TICK = 120_000;
  let prev = { healthy: true, reason: null, postedAt: 0 };
  let worstGap = 0;
  for (let now = TICK; now <= 3_600_000; now += TICK) {
    if (shouldPost(prev, obs, now, HB, TICK)) {
      worstGap = Math.max(worstGap, now - prev.postedAt);
      prev = { ...prev, postedAt: now };
    }
  }
  assert.ok(worstGap <= HB, `gap ${worstGap} exceeds the heartbeat ${HB}`);
  assert.ok(worstGap >= TICK, "it posts on a heartbeat, not on every tick");
});

test("a clock that went backwards posts at once", () => {
  const obs = healthObservation(ok, cfg);
  const prev = { healthy: true, reason: null, postedAt: 5_000_000 };
  assert.equal(shouldPost(prev, obs, 1_000_000, 300_000, 120_000), true);
});
