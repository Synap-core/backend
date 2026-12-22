#!/usr/bin/env node
/**
 * host-probe.mjs — tells the pod how a host (any Linux or macOS machine) is doing.
 *
 * Builds ONE `host.health` observation and posts it to the pod's Hub door
 * `observations.append` with the same poster as pod-observation.mjs (the key
 * is the host's own agent key, so the fact is keyed). It posts when the
 * healthy state or reason changes, otherwise every HEARTBEAT_S (the gap between
 * posts never exceeds it, so payload periodS is HEARTBEAT_S). The
 * pod notices a SILENT host itself (a frozen host cannot report that).
 *
 *   payload: { host, healthy, reason?, rootWritable, diskFreeGb, load1,
 *              running?, queued?, maintenance, periodS, graceS }
 *   healthy = rootWritable && diskFreeGb >= DISK_MIN_GB && !maintenance
 *
 * Usage (node builtins only, no install; run it from cron or a timer every PERIOD_S, the tick):
 *   SYNAP_POD_URL=https://pod.example SYNAP_OBS_KEY=... HOST_NAME=devbox \
 *     node host-probe.mjs            probe, then post if due
 *     node host-probe.mjs --dry-run  print the observation, post nothing
 *
 * Env: HOST_NAME (default os.hostname()), PERIOD_S=120, GRACE_S=240,
 *   HEARTBEAT_S=300, DISK_MIN_GB=15, DISK_PATH=/, MAINTENANCE_FILE (optional
 *   path; its presence means maintenance), STATUS_CMD (optional command
 *   printing the devbox-status JSON; its `running`, `queued`, `maintenance`
 *   are added), STATE_DIR (default $XDG_RUNTIME_DIR, else the OS temp dir).
 *
 * The root-writable probe is a REAL write+fsync+unlink in DISK_PATH: after an
 * ext4 abort /proc/mounts still says rw. A read-only root is still POSTED
 * (it only needs the network). A pod that refuses the key or the type is a
 * warning and exit 0, like dev-repo-snapshot.mjs; any other refusal exits 1.
 * Test: node --test scripts/host-probe.test.mjs
 */
import { execFile } from "node:child_process";
import {
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  readFileSync,
  statfsSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { hostname, loadavg, tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { isKeyRefusal, postObservation } from "./pod-observation.mjs";

const run = promisify(execFile);
const SOURCE = "host-probe";

/** Real write+fsync+unlink of a temp file in `dir`; false on any failure. */
export function probeRootWritable(dir, fs = {}) {
  const {
    open = openSync,
    write = writeSync,
    sync = fsyncSync,
    close = closeSync,
    unlink = unlinkSync,
  } = fs;
  const path = join(dir, `.host-probe-${process.pid}-${Date.now()}`);
  let fd;
  try {
    fd = open(path, "w");
    write(fd, "ok");
    sync(fd);
    close(fd);
    fd = undefined;
    unlink(path);
    return true;
  } catch {
    if (fd !== undefined) {
      try {
        close(fd);
      } catch {
        // best effort: the probe already failed, only the verdict matters
      }
    }
    try {
      unlink(path);
    } catch {
      // best effort: the temp file may never have been created
    }
    return false;
  }
}

/** Free space at `path` in GB (1 decimal), or 0 when it cannot be read. */
function probeDiskFreeGb(path, statfs = statfsSync) {
  try {
    const s = statfs(path);
    return (
      Math.round(((Number(s.bavail) * Number(s.bsize)) / 1024 ** 3) * 10) / 10
    );
  } catch {
    return 0;
  }
}

// A count from an array, a number, or an object of arrays (devbox-status
// reports `queued` as { light: [...], heavy: [...] }).
const count = (v) => {
  if (Array.isArray(v)) return v.length;
  if (typeof v === "number") return v;
  if (v && typeof v === "object") {
    const parts = Object.values(v).map(count);
    return parts.every((n) => n === undefined)
      ? undefined
      : parts.reduce((a, n) => a + (n ?? 0), 0);
  }
  return undefined;
};

/** The devbox-status JSON's `running`, `queued`, `maintenance` (counts / flag), or {}. */
export function statusExtras(status) {
  if (!status || typeof status !== "object") return {};
  const out = {};
  const running = count(status.running);
  const queued = count(status.queued);
  if (running !== undefined) out.running = running;
  if (queued !== undefined) out.queued = queued;
  // devbox-status puts the flag under `host`; a flat `maintenance` also counts.
  const flag = status.host?.maintenance ?? status.maintenance;
  if (flag !== undefined) out.maintenance = Boolean(flag);
  return out;
}

/** The verdict and, when unhealthy, which checks failed. */
function judge({ rootWritable, diskFreeGb, maintenance, diskMinGb }) {
  const reasons = [];
  if (!rootWritable) reasons.push("root not writable");
  if (diskFreeGb < diskMinGb)
    reasons.push(`disk free ${diskFreeGb} GB < ${diskMinGb} GB`);
  if (maintenance) reasons.push("maintenance");
  return reasons.length
    ? { healthy: false, reason: reasons.join("; ") }
    : { healthy: true };
}

/** The host.health observation from measured facts. */
export function healthObservation(facts, cfg, now = new Date()) {
  const { healthy, reason } = judge({
    rootWritable: facts.rootWritable,
    diskFreeGb: facts.diskFreeGb,
    maintenance: facts.maintenance,
    diskMinGb: cfg.diskMinGb,
  });
  return {
    type: "host.health",
    subjectId: cfg.host,
    subjectType: "host",
    occurredAt: now.toISOString(),
    data: {
      host: cfg.host,
      healthy,
      ...(reason ? { reason } : {}),
      rootWritable: facts.rootWritable,
      diskFreeGb: facts.diskFreeGb,
      load1: facts.load1,
      ...(facts.running !== undefined ? { running: facts.running } : {}),
      ...(facts.queued !== undefined ? { queued: facts.queued } : {}),
      maintenance: facts.maintenance,
      periodS: cfg.heartbeatS,
      graceS: cfg.graceS,
      source: SOURCE,
    },
  };
}

/**
 * Post now? On a changed healthy/reason, when the heartbeat is due, or when the
 * clock went backwards. The probe only runs every tickMs, so "due" means the
 * NEXT tick would overshoot the heartbeat: the gap between posts then never
 * exceeds heartbeatMs, which is the periodS the pod arms its silence Wait with.
 */
export function shouldPost(prev, obs, nowMs, heartbeatMs, tickMs = 0) {
  if (!prev) return true;
  const { healthy, reason } = obs.data;
  if (prev.healthy !== healthy || (prev.reason ?? null) !== (reason ?? null))
    return true;
  if (nowMs < prev.postedAt) return true;
  return nowMs - prev.postedAt + tickMs >= heartbeatMs;
}

function configFromEnv(env = process.env) {
  const num = (k, d) => {
    const n = Number(env[k]);
    return env[k] !== undefined && env[k] !== "" && Number.isFinite(n) ? n : d;
  };
  return {
    host: env.HOST_NAME || hostname(),
    periodS: num("PERIOD_S", 120),
    graceS: num("GRACE_S", 240),
    heartbeatS: num("HEARTBEAT_S", 300),
    diskMinGb: num("DISK_MIN_GB", 15),
    diskPath: env.DISK_PATH || "/",
    maintenanceFile: env.MAINTENANCE_FILE || "",
    statusCmd: env.STATUS_CMD || "",
    stateDir: env.STATE_DIR || env.XDG_RUNTIME_DIR || tmpdir(),
  };
}

const log = (line) => console.error(`${new Date().toISOString()} ${line}`);

function readState(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function writeState(file, state) {
  try {
    writeFileSync(file, JSON.stringify(state));
  } catch (e) {
    log(
      `WARN state not saved (${String(e.message ?? e).slice(0, 100)}); will post anyway next time`
    );
  }
}

async function readStatus(cmd) {
  if (!cmd) return {};
  try {
    const parts = cmd.split(/\s+/);
    const { stdout } = await run(parts[0], parts.slice(1), {
      timeout: 30_000,
      maxBuffer: 8 * 1024 * 1024,
    });
    return statusExtras(JSON.parse(stdout));
  } catch (e) {
    log(
      `WARN STATUS_CMD failed: ${String(e.message ?? e)
        .split("\n")[0]
        .slice(0, 150)}`
    );
    return {};
  }
}

/** Measure this host. */
async function measure(cfg) {
  const extras = await readStatus(cfg.statusCmd);
  const fileMaintenance = cfg.maintenanceFile
    ? existsSync(cfg.maintenanceFile)
    : false;
  return {
    rootWritable: probeRootWritable(cfg.diskPath),
    diskFreeGb: probeDiskFreeGb(cfg.diskPath),
    load1: Math.round(loadavg()[0] * 100) / 100,
    ...extras,
    maintenance: fileMaintenance || extras.maintenance === true,
  };
}

async function main() {
  const dry = process.argv.includes("--dry-run");
  const cfg = configFromEnv();
  const obs = healthObservation(await measure(cfg), cfg);
  if (dry) {
    console.log(JSON.stringify(obs, null, 2));
    return;
  }
  const podUrl = process.env.SYNAP_POD_URL;
  const key = process.env.SYNAP_OBS_KEY;
  if (!podUrl || !key) {
    log(
      "WARN SYNAP_POD_URL / SYNAP_OBS_KEY not set, nothing posted (use --dry-run to print)"
    );
    return;
  }
  const stateFile = join(
    cfg.stateDir,
    `host-probe-${cfg.host.replace(/[^\w.-]/g, "_")}.json`
  );
  const now = Date.now();
  const prev = readState(stateFile);
  if (!shouldPost(prev, obs, now, cfg.heartbeatS * 1000, cfg.periodS * 1000))
    return;
  let error;
  try {
    error = await postObservation(podUrl, key, obs);
  } catch (e) {
    error = `unreachable: ${String(e.message ?? e).slice(0, 200)}`;
  }
  // A refused key is a warning, not a failure (as dev-repo-snapshot). Any other
  // refusal, a 400 included, is an error: a probe the pod rejects must show as failed.
  if (isKeyRefusal(error)) {
    log(
      `WARN the pod refused ${obs.type} ${cfg.host}: ${error}. Nothing recorded; the key needs the event.host.create grant.`
    );
    return;
  }
  if (error) {
    log(`ERROR the pod did not record ${obs.type} ${cfg.host}: ${error}`);
    process.exitCode = 1;
    return;
  }
  writeState(stateFile, {
    healthy: obs.data.healthy,
    reason: obs.data.reason ?? null,
    postedAt: now,
  });
  log(
    `posted ${obs.type} ${cfg.host} (healthy=${obs.data.healthy}${obs.data.reason ? `, ${obs.data.reason}` : ""})`
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((err) => {
    log(`ERROR ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  });
}
