/**
 * One section per async chain (`withIdentityLock`): a door reached from inside
 * a section takes no second place, and work that outlives the section takes
 * its own.
 */
import { afterEach, describe, expect, it } from "vitest";
import { registerIdentityLock, withIdentityLock } from "./identity-lock.js";

const email = (value: string) => [{ type: "email" as const, value }];

/** Each key set asked for, in order. */
function counting(): string[][] {
  const asked: string[][] = [];
  registerIdentityLock((keys, fn) => {
    asked.push([...keys]);
    return fn();
  });
  return asked;
}

afterEach(() => registerIdentityLock(undefined));

describe("withIdentityLock", () => {
  it("a nested door runs in its caller's section", async () => {
    const asked = counting();
    const out = await withIdentityLock("u", email("a@x.test"), () =>
      withIdentityLock("u", email("b@x.test"), async () => "made")
    );
    expect(out).toBe("made");
    expect(asked).toHaveLength(1);
  });

  it("work that outlives the section takes its own", async () => {
    const asked = counting();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let later: Promise<unknown> = Promise.resolve();
    await withIdentityLock("u", email("a@x.test"), async () => {
      later = gate.then(() =>
        withIdentityLock("u", email("b@x.test"), async () => "later")
      );
    });
    release();
    await later;
    expect(asked).toHaveLength(2);
  });

  it("passes the section's error on unchanged and closes it", async () => {
    const asked = counting();
    const failure = new Error("refused");
    await expect(
      withIdentityLock("u", email("a@x.test"), async () => {
        throw failure;
      })
    ).rejects.toBe(failure);
    await withIdentityLock("u", email("a@x.test"), async () => "again");
    expect(asked).toHaveLength(2);
  });

  it("hands the runner the write's handle and what to do when busy", async () => {
    const seen: unknown[] = [];
    registerIdentityLock((_keys, fn, options) => {
      seen.push(options);
      return fn();
    });
    const tx = {};
    await withIdentityLock("u", email("a@x.test"), async () => "made", {
      db: tx,
      whenBusy: "fail",
    });
    expect(seen).toEqual([{ db: tx, whenBusy: "fail" }]);
  });
});
