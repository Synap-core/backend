/**
 * Inbound webhook secrets move into the vault only when this version serves
 * and no update is running. And the start goes through it.
 */
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The pod state reader's imports validate config at load; nothing connects.
vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://unused:unused@127.0.0.1:1/unused";
});
import {
  moveWebhookSecretsOnceServing,
  readServingState,
  UPDATE_RUN_STALE_MS,
  type ServingState,
} from "./move-webhook-secrets-once-serving.js";

describe("readServingState", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pod-state-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const runFile = () => join(dir, "update-run");

  it("the canary is the canary, whatever the host's files say", async () => {
    expect(await readServingState({ SYNAP_UPDATE_CANARY: "1" }, dir)).toBe(
      "canary"
    );
  });

  it("serves when no update runs, or the pod has no state folder", async () => {
    expect(await readServingState({}, dir)).toBe("serving");
    expect(await readServingState({}, join(dir, "absent"))).toBe("serving");
  });

  it("an update is running while the engine's run file is there", async () => {
    writeFileSync(runFile(), "pid=1\nphase=apply\nsafe=0\n");
    expect(await readServingState({}, dir)).toBe("updating");
    rmSync(runFile());
    expect(await readServingState({}, dir)).toBe("serving");
  });

  it("a run file no engine has touched for a day is not a running update", async () => {
    writeFileSync(runFile(), "pid=1\nphase=apply\nsafe=0\n");
    const old = new Date(Date.now() - UPDATE_RUN_STALE_MS - 60_000);
    utimesSync(runFile(), old, old);
    expect(await readServingState({}, dir)).toBe("serving");
  });

  it("a state it cannot read is an error, never 'serving'", async () => {
    // The state folder is a file: ENOTDIR, not ENOENT.
    writeFileSync(runFile(), "x");
    await expect(readServingState({}, runFile())).rejects.toThrow(/ENOTDIR/);
  });
});

describe("moveWebhookSecretsOnceServing", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const mover = () => vi.fn(async () => ({ moved: 1, failed: 0 }));

  it("serving: moves at once, and once", async () => {
    const move = mover();
    await moveWebhookSecretsOnceServing({ move, state: async () => "serving" });
    expect(move).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(move).toHaveBeenCalledTimes(1);
  });

  it("the canary never moves, and never looks again", async () => {
    const move = mover();
    const state = vi.fn(async (): Promise<ServingState> => "canary");
    await moveWebhookSecretsOnceServing({ move, state });
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(move).not.toHaveBeenCalled();
    expect(state).toHaveBeenCalledTimes(1);
  });

  it("swapped in by an update: waits for its outcome, then moves with no restart", async () => {
    const move = mover();
    let current: ServingState = "updating";
    await moveWebhookSecretsOnceServing({ move, state: async () => current });
    await vi.advanceTimersByTimeAsync(600_000);
    expect(move).not.toHaveBeenCalled();
    current = "serving";
    await vi.advanceTimersByTimeAsync(60_000);
    expect(move).toHaveBeenCalledTimes(1);
  });

  it("cannot tell: waits, and moves once it can", async () => {
    const move = mover();
    const state = vi
      .fn<() => Promise<ServingState>>()
      .mockRejectedValueOnce(new Error("EACCES"))
      .mockResolvedValue("serving");
    await moveWebhookSecretsOnceServing({ move, state });
    expect(move).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(move).toHaveBeenCalledTimes(1);
  });

  it("a move that fails does not fail the start", async () => {
    await expect(
      moveWebhookSecretsOnceServing({
        move: async () => {
          throw new Error("no connection");
        },
        state: async () => "serving",
      })
    ).resolves.toBeUndefined();
  });
});

describe("startup-hooks.ts moves through it (source tripwire)", () => {
  // The whole start needs a real pod: this reads that the move is handed to
  // the door above and called nowhere beside it.
  const src = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "..", "startup-hooks.ts"),
    "utf8"
  );
  it("the start hands it the real move, and never calls the move itself", () => {
    expect(src).toMatch(
      /await moveWebhookSecretsOnceServing\(\{\s*move: moveLegacyInboundSecrets,?\s*\}\);/
    );
    expect(src).not.toMatch(/moveLegacyInboundSecrets\(/);
  });
});
