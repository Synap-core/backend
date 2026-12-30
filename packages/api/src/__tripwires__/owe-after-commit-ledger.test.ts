import { describe, it, expect } from "vitest";
import { execFileSync } from "child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "fs";
import { join, relative } from "path";
import { fileURLToPath } from "url";
import { stripComments } from "../../../../scripts/strip-comments.mjs";

/**
 * TRIPWIRE — a fact is OWED in its write's transaction, never after its
 * commit (durable events E2, lead decision 14 Dec 2026 for wave W-a).
 *
 * `oweEvent(tx, …)` in the write's own transaction is the door: the fact and
 * the write commit together or not at all. Owing AFTER the commit
 * (`oweEvent(db, …)` on the pool, or a helper named `oweAndDispatch`) loses
 * the fact when the process dies between the two. The debt is PAID: the last
 * file that owed after its commit (`tracks-service.ts`) reads 0 below, no
 * file may owe that way, and the ledger stays to keep it so.
 *
 * EXACT and SHRINK-ONLY, both enforced: a new post-commit owe fails (owe it
 * in the transaction instead); a removed one fails too, until the ledger
 * records the lower count, so it never claims debt that is gone. The ledger
 * is a HISTORY, appended to and never edited: the allowance is a file's
 * LAST line, and a line may only LOWER its file's count (0 = paid). A file
 * absent from the first day's lines can never join. So raising the debt
 * means rewriting a past line, which this file's diff shows plainly.
 *
 * A PR could still rewrite the whole history in one diff, so the history is
 * also compared with main's: this file at the merge base with origin/main
 * (CI's shallow checkout: main's tip, fetched; a commit named but not held is
 * fetched once). Main's lines must stay, in order and unedited;
 * LEDGER_OPENED_ON must not move; no file's allowance and not the total may
 * rise above main's. Main's copy may still be the first format (a plain
 * `POST_COMMIT_OWE_LEDGER` record, no history): then only its allowances bind.
 * When main's copy cannot be read the check FAILS in CI and is skipped only
 * on a machine without origin/main; a base without this file binds nothing
 * beyond the file's own rules.
 *
 * A SECOND SHAPE, the owe-only transaction: `db.transaction((tx) =>
 * oweEvent(tx, …))`, a transaction whose ONLY work is the owe, shares its
 * transaction with no write at all: the same loss as owing after a commit
 * (the write it describes already committed, or is not a row). It is allowed
 * ONLY where there is no write to share with, named in
 * `OWE_ONLY_TRANSACTIONS` with its reason, exact per file (a new one fails:
 * owe it in the write's transaction; a removed one fails until the entry is
 * lowered). A fact about a message (`ai.nudge.posted`) owes in the message
 * insert's transaction (`DeliveryService`, `delivery-router`); only a nudge
 * that wrote no message owes alone.
 *
 * Scanned by GLOB (every `packages/<pkg>/src` and `apps/<app>/src`, tests
 * excluded), comments stripped. It sees calls spelled `oweAndDispatch(` and
 * `oweEvent(` / `oweEvents(` on a pool handle: `db`, `this.db`,
 * `getDb()`, `await getDb()`. A fact owed on a pool handle under another
 * name (a local alias of `db`) is not seen.
 */

const HERE = fileURLToPath(new URL(".", import.meta.url));
const REPO = join(HERE, "..", "..", "..", "..");

/**
 * The debt's history, oldest first, APPEND ONLY: add a dated line when a
 * file's debt shrinks; never edit or delete a line.
 */
const POST_COMMIT_OWE_HISTORY: ReadonlyArray<{
  on: string;
  file: string;
  count: number;
}> = [
  // Goal create / status / stage move / loop on (W-a interim, see above).
  {
    on: "2026-12-14",
    file: "packages/api/src/services/tracks/tracks-service.ts",
    count: 4,
  },
  // Each goal write owes in its own transaction.
  {
    on: "2026-12-27",
    file: "packages/api/src/services/tracks/tracks-service.ts",
    count: 0,
  },
];

/** The first day of the history: the only day a file may join it. */
const LEDGER_OPENED_ON = "2026-12-14";

/** Every post-commit owe still allowed, per file: its last history line. */
function ledger(
  history: typeof POST_COMMIT_OWE_HISTORY
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const line of history) out[line.file] = line.count;
  return out;
}

/** Why a history breaks the shrink-only rule, or [] when it holds. */
function historyViolations(
  history: typeof POST_COMMIT_OWE_HISTORY,
  openedOn: string = LEDGER_OPENED_ON
): string[] {
  const out: string[] = [];
  const last = new Map<string, number>();
  let prevDay = "";
  for (const { on, file, count } of history) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(on)) out.push(`${file}: bad date ${on}`);
    if (on < prevDay) out.push(`${file}: ${on} is before ${prevDay}`);
    prevDay = on;
    if (!Number.isInteger(count) || count < 0) {
      out.push(`${file}: bad count ${count}`);
    }
    const before = last.get(file);
    if (before === undefined && on !== openedOn) {
      out.push(`${file}: joins the ledger on ${on}; new debt never does`);
    }
    if (before !== undefined && count >= before) {
      out.push(
        `${file}: ${before} -> ${count} on ${on}; a line may only lower it`
      );
    }
    last.set(file, count);
  }
  return out;
}

const POST_COMMIT_OWE_LEDGER = ledger(POST_COMMIT_OWE_HISTORY);

type LedgerText = {
  history: typeof POST_COMMIT_OWE_HISTORY;
  openedOn: string;
};

/** The history and opening day written in a copy of this file, or null. */
function parseLedgerSource(src: string): LedgerText | null {
  const code = stripComments(src, "ts");
  const opened = /const LEDGER_OPENED_ON = "([^"]*)"/.exec(code);
  const block = /const POST_COMMIT_OWE_HISTORY[^=]*=\s*\[([\s\S]*?)\];/.exec(
    code
  );
  if (!opened || !block) return null;
  const history: Array<{ on: string; file: string; count: number }> = [];
  const LINE =
    /\{\s*on:\s*"([^"]*)",\s*file:\s*"([^"]*)",\s*count:\s*(-?\d+),?\s*\}/g;
  for (const m of block[1]!.matchAll(LINE)) {
    history.push({ on: m[1]!, file: m[2]!, count: Number(m[3]) });
  }
  // Every object in the array must be a line the pattern read.
  if ((block[1]!.match(/\{/g)?.length ?? 0) !== history.length) return null;
  return { history, openedOn: opened[1]! };
}

/**
 * Main's copy: its allowance per file, and its history when it has one (null
 * for the first format, a plain `POST_COMMIT_OWE_LEDGER` record).
 */
type BaseLedger = {
  allowance: Record<string, number>;
  text: LedgerText | null;
};

/** Main's ledger in either format, or null when neither reads cleanly. */
function parseBaseSource(src: string): BaseLedger | null {
  const text = parseLedgerSource(src);
  if (text) return { allowance: ledger(text.history), text };
  const code = stripComments(src, "ts");
  const record =
    /const POST_COMMIT_OWE_LEDGER\s*:\s*Record<string,\s*number>\s*=\s*\{([\s\S]*?)\};/.exec(
      code
    );
  if (!record) return null;
  const allowance: Record<string, number> = {};
  const ENTRY = /"([^"]*)"\s*:\s*(-?\d+)\s*,?/g;
  for (const m of record[1]!.matchAll(ENTRY)) allowance[m[1]!] = Number(m[2]);
  // Every entry in the record must be one the pattern read.
  if (record[1]!.replace(ENTRY, "").trim() !== "") return null;
  return { allowance, text: null };
}

/** Why this history rises above main's, or [] when it holds. */
function baseViolations(current: LedgerText, base: BaseLedger): string[] {
  const out: string[] = [];
  if (base.text && current.openedOn !== base.text.openedOn) {
    out.push(
      `LEDGER_OPENED_ON moved from ${base.text.openedOn} to ${current.openedOn}`
    );
  }
  (base.text?.history ?? []).forEach((line, i) => {
    const now = current.history[i];
    if (
      !now ||
      now.on !== line.on ||
      now.file !== line.file ||
      now.count !== line.count
    ) {
      out.push(
        `main's line ${i + 1} (${line.file} ${line.count} on ${line.on}) was edited or removed; the history is append-only`
      );
    }
  });
  const was = base.allowance;
  const is = ledger(current.history);
  for (const [file, count] of Object.entries(is)) {
    if (count > (was[file] ?? 0)) {
      out.push(`${file}: ${was[file] ?? 0} on main -> ${count}`);
    }
  }
  const total = (l: Record<string, number>) =>
    Object.values(l).reduce((a, b) => a + b, 0);
  if (total(is) > total(was)) {
    out.push(`total ${total(was)} on main -> ${total(is)}`);
  }
  return out;
}

/** CI must read main's copy; only a local run without origin/main skips. */
function whenBaseUnreadable(env: NodeJS.ProcessEnv): "fail" | "skip" {
  return env.CI && env.CI !== "false" ? "fail" : "skip";
}

const THIS_FILE = fileURLToPath(import.meta.url);
const LEDGER_PATH = relative(REPO, THIS_FILE).split("\\").join("/");

/**
 * CI's shallow checkout is shared by every test file of a shard, and other
 * tripwires fetch into it too. Git refuses a second shallow fetch while the
 * first holds `.git/shallow.lock`, so wait for it; any other error is thrown.
 */
function retryOnShallowLock<T>(run: () => T, attempts = 30, waitMs = 1000): T {
  for (let attempt = 1; ; attempt++) {
    try {
      return run();
    } catch (error) {
      if (attempt >= attempts || !String(error).includes("shallow.lock")) {
        throw error;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, waitMs);
    }
  }
}

/**
 * This file as main has it: at the merge base, else (CI) main's fetched tip.
 * `ledger: null` when the base has no such file.
 */
function readBaseLedger():
  { ref: string; ledger: BaseLedger | null } | { error: string } {
  const git = (args: string[]) =>
    execFileSync("git", args, {
      cwd: REPO,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 60_000,
    });
  let ref: string;
  try {
    ref = git(["merge-base", "HEAD", "origin/main"]).trim();
  } catch (mergeBaseError) {
    if (whenBaseUnreadable(process.env) === "skip") {
      return { error: `no merge base with origin/main: ${mergeBaseError}` };
    }
    try {
      retryOnShallowLock(() =>
        git(["fetch", "-q", "--depth=1", "origin", "main"])
      );
      ref = git(["rev-parse", "FETCH_HEAD"]).trim();
    } catch (fetchError) {
      return { error: `cannot fetch origin/main: ${fetchError}` };
    }
  }
  const has = (spec: string) => {
    try {
      git(["cat-file", "-e", spec]);
      return true;
    } catch {
      return false;
    }
  };
  // A shallow clone can name a commit it does not hold: fetch it once.
  if (!has(`${ref}^{tree}`)) {
    try {
      retryOnShallowLock(() =>
        git(["fetch", "-q", "--no-tags", "--depth=1", "origin", ref])
      );
    } catch (fetchError) {
      return { error: `cannot fetch ${ref}: ${fetchError}` };
    }
    if (!has(`${ref}^{tree}`)) {
      return { error: `${ref} is not in this clone, even after fetching it` };
    }
  }
  if (!has(`${ref}:${LEDGER_PATH}`)) return { ref, ledger: null };
  try {
    const parsed = parseBaseSource(git(["show", `${ref}:${LEDGER_PATH}`]));
    return parsed
      ? { ref, ledger: parsed }
      : { error: `${ref}:${LEDGER_PATH} has no readable ledger` };
  } catch (showError) {
    return { error: `git show ${ref}:${LEDGER_PATH}: ${showError}` };
  }
}

/** The owe door itself (its own delegation is not a call site). */
const DEFINITION = "packages/events/src/owed-events.ts";

/**
 * `oweAndDispatch(`, or `oweEvent(` / `oweEvents(` whose executor is a pool
 * handle: `db`, `this.db`, `getDb()`, `await getDb()`.
 */
const POST_COMMIT_OWE =
  /\boweAndDispatch\s*\(|\boweEvents?\s*\(\s*(?:(?:this\s*\.\s*)?db\b|(?:await\s+)?getDb\s*\(\s*\))/g;

/**
 * The owe-only transactions: `.transaction(` whose callback's whole body is
 * one `owe…(tx, …)` call (`oweEvent`, `oweEvents`, a helper named `owe…`),
 * as an expression body or a block of that one call.
 */
const OWE_ONLY_OPEN =
  /\.transaction\s*\(\s*(?:async\s*)?\(?\s*(\w+)\s*\)?\s*=>\s*(\{\s*(?:return\s+)?)?(?:await\s+)?owe\w*\s*\(\s*(?=\1\b)/g;

function countOweOnlyTransactions(code: string): number {
  let n = 0;
  for (const m of code.matchAll(OWE_ONLY_OPEN)) {
    let i = m.index! + m[0].length;
    let depth = 1;
    while (i < code.length && depth > 0) {
      if (code[i] === "(") depth++;
      else if (code[i] === ")") depth--;
      i++;
    }
    const tail = m[2] ? /^\s*;?\s*\}\s*\)/ : /^\s*\)/;
    if (tail.test(code.slice(i))) n++;
  }
  return n;
}

/**
 * Every owe-only transaction still allowed, per file, and why it has no
 * write to share a transaction with. Exact.
 */
const OWE_ONLY_TRANSACTIONS: Record<string, { count: number; why: string }> = {
  "apps/api/src/webhooks/intelligence.ts": {
    count: 1,
    why: "an outside service's callback: the fact is the record, nothing else is written",
  },
  "packages/api/src/services/knowhow/delivery-record.ts": {
    count: 2,
    why: "rules sent or a skill loaded: a read, so the fact is the only record",
  },
  "packages/api/src/routers/hub-protocol/rest/commands.ts": {
    count: 1,
    why: "an executed command: a record of an outside action, owed after it ran",
  },
  "packages/api/src/routers/hub-protocol/rest/events.ts": {
    count: 1,
    why: "an agent run report: the run's one events row IS the record",
  },
  "packages/api/src/utils/nudge-fact.ts": {
    count: 1,
    why: "a nudge that wrote no message (notification or outside connector): a record of an outside action, owed after the send",
  },
  "packages/api/src/services/github/github-pass.ts": {
    count: 1,
    why: "the code pass's trail: it writes nothing else to the pod, so its fact is the record",
  },
  "packages/api/src/services/event-sync/connection-sync.ts": {
    count: 1,
    why: "a projection signal: a progress hint with no row behind it",
  },
  "packages/jobs/src/utils/left-out-conversations.ts": {
    count: 1,
    why: "a conversation an automation did not read: nothing is written, so the fact is the record",
  },
};

function oweOnlyTransactions(): Map<string, number> {
  const found = new Map<string, number>();
  for (const root of scanRoots()) {
    for (const file of sourceFiles(root)) {
      const rel = relative(REPO, file).split("\\").join("/");
      if (rel === DEFINITION) continue;
      const n = countOweOnlyTransactions(
        stripComments(readFileSync(file, "utf8"), "ts")
      );
      if (n > 0) found.set(rel, n);
    }
  }
  return found;
}

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist" || name.startsWith(".")) {
      continue;
    }
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "__tests__" || name === "__tripwires__") continue;
      sourceFiles(full, out);
    } else if (
      /\.(ts|tsx|mts)$/.test(name) &&
      !/\.(test|spec)\.(ts|tsx|mts)$/.test(name) &&
      !name.endsWith(".d.ts")
    ) {
      out.push(full);
    }
  }
  return out;
}

function scanRoots(): string[] {
  const roots: string[] = [];
  for (const top of ["packages", "apps"]) {
    const base = join(REPO, top);
    if (!existsSync(base)) continue;
    for (const pkg of readdirSync(base)) {
      const src = join(base, pkg, "src");
      if (existsSync(src) && statSync(src).isDirectory()) roots.push(src);
    }
  }
  return roots;
}

function postCommitOwes(): Map<string, number> {
  const found = new Map<string, number>();
  for (const root of scanRoots()) {
    for (const file of sourceFiles(root)) {
      const rel = relative(REPO, file).split("\\").join("/");
      if (rel === DEFINITION) continue;
      const code = stripComments(readFileSync(file, "utf8"), "ts");
      const n = code.match(POST_COMMIT_OWE)?.length ?? 0;
      if (n > 0) found.set(rel, n);
    }
  }
  return found;
}

describe("a fact is owed in its write's transaction, never after commit", () => {
  const found = postCommitOwes();

  it("the scan reaches the sources (non-vacuous)", () => {
    // The door's own file is skipped as a call site, so it must be the door,
    // and it must offer no post-commit form.
    expect(existsSync(join(REPO, DEFINITION))).toBe(true);
    const door = readFileSync(join(REPO, DEFINITION), "utf8");
    expect(door).toMatch(/export async function oweEvent\(/);
    expect(door).not.toMatch(/\boweAndDispatch\b/);
    for (const [file, allowed] of Object.entries(POST_COMMIT_OWE_LEDGER)) {
      if (allowed > 0) expect(existsSync(join(REPO, file)), file).toBe(true);
    }
    expect(scanRoots().length).toBeGreaterThan(5);
  });

  it("the ledger only shrinks: its history is appended to, never raised", () => {
    expect(
      historyViolations(POST_COMMIT_OWE_HISTORY),
      "never raise a count or add a file: owe the fact in the write's transaction instead"
    ).toEqual([]);
  });

  it("the shrink-only rule refuses a raise and a late file, allows a lowering (non-vacuous)", () => {
    const file = "packages/api/src/x.ts";
    const seed = { on: LEDGER_OPENED_ON, file, count: 2 };
    expect(
      historyViolations([seed, { on: "2026-12-20", file, count: 1 }])
    ).toEqual([]);
    expect(
      historyViolations([seed, { on: "2026-12-20", file, count: 3 }])
    ).toHaveLength(1);
    expect(
      historyViolations([seed, { on: "2026-12-20", file, count: 2 }])
    ).toHaveLength(1);
    expect(
      historyViolations([
        seed,
        { on: "2026-12-20", file: "packages/api/src/y.ts", count: 1 },
      ])
    ).toHaveLength(1);
  });

  it("this file's ledger text reads back as the ledger (non-vacuous)", () => {
    expect(parseLedgerSource(readFileSync(THIS_FILE, "utf8"))).toEqual({
      history: POST_COMMIT_OWE_HISTORY,
      openedOn: LEDGER_OPENED_ON,
    });
  });

  const BASE = readBaseLedger();
  it.skipIf("error" in BASE && whenBaseUnreadable(process.env) === "skip")(
    "the ledger never rises above main's (this file at the merge base)",
    () => {
      if ("error" in BASE) {
        throw new Error(
          `main's ledger could not be read, and CI must compare with it: ${BASE.error}`
        );
      }
      // No such file at the base: only this file's own rules (above) bind.
      if (BASE.ledger === null) return;
      expect(
        baseViolations(
          { history: POST_COMMIT_OWE_HISTORY, openedOn: LEDGER_OPENED_ON },
          BASE.ledger
        ),
        `compared with ${BASE.ref}: owe the fact in the write's transaction instead of raising main's ledger`
      ).toEqual([]);
    }
  );

  it("the main comparison refuses a rewritten history, allows an appended lowering (non-vacuous)", () => {
    const file = "packages/api/src/x.ts";
    const mainText: LedgerText = {
      history: [{ on: LEDGER_OPENED_ON, file, count: 2 }],
      openedOn: LEDGER_OPENED_ON,
    };
    const main: BaseLedger = {
      allowance: ledger(mainText.history),
      text: mainText,
    };
    const lowered: LedgerText = {
      history: [...mainText.history, { on: "2026-12-20", file, count: 1 }],
      openedOn: LEDGER_OPENED_ON,
    };
    expect(baseViolations(mainText, main)).toEqual([]);
    expect(baseViolations(lowered, main)).toEqual([]);
    // The seed line raised in place: passes historyViolations, not main's.
    const raised: LedgerText = {
      history: [{ on: LEDGER_OPENED_ON, file, count: 3 }],
      openedOn: LEDGER_OPENED_ON,
    };
    expect(historyViolations(raised.history)).toEqual([]);
    expect(baseViolations(raised, main)).toEqual([
      expect.stringContaining("was edited or removed"),
      `${file}: 2 on main -> 3`,
      "total 2 on main -> 3",
    ]);
    // A new file slipped in by moving the opening day.
    const moved: LedgerText = {
      history: [
        { on: "2026-12-20", file, count: 2 },
        { on: "2026-12-20", file: "packages/api/src/y.ts", count: 1 },
      ],
      openedOn: "2026-12-20",
    };
    expect(historyViolations(moved.history, moved.openedOn)).toEqual([]);
    const why = baseViolations(moved, main);
    expect(why).toContain(
      `LEDGER_OPENED_ON moved from ${LEDGER_OPENED_ON} to 2026-12-20`
    );
    expect(why).toContain("packages/api/src/y.ts: 0 on main -> 1");
    expect(why).toContain("total 2 on main -> 3");
  });

  it("main's first-format ledger (a plain record) binds its allowances (non-vacuous)", () => {
    const file = "packages/api/src/x.ts";
    const legacy = parseBaseSource(
      [
        "const POST_COMMIT_OWE_LEDGER: Record<string, number> = {",
        "  // a comment",
        `  "${file}": 2,`,
        "};",
      ].join("\n")
    );
    expect(legacy).toEqual({ allowance: { [file]: 2 }, text: null });
    const at = (count: number): LedgerText => ({
      history: [{ on: LEDGER_OPENED_ON, file, count }],
      openedOn: LEDGER_OPENED_ON,
    });
    expect(baseViolations(at(2), legacy!)).toEqual([]);
    expect(baseViolations(at(3), legacy!)).toEqual([
      `${file}: 2 on main -> 3`,
      "total 2 on main -> 3",
    ]);
    // A record with an entry the pattern cannot read is refused, not guessed.
    expect(
      parseBaseSource(
        "const POST_COMMIT_OWE_LEDGER: Record<string, number> = { [X]: 2 };"
      )
    ).toBeNull();
    // This file reads as a base too, in its history format.
    expect(parseBaseSource(readFileSync(THIS_FILE, "utf8"))?.allowance).toEqual(
      POST_COMMIT_OWE_LEDGER
    );
  });

  it("waits out another fetch's shallow lock, and only that", () => {
    let calls = 0;
    const locked = () => {
      if (++calls < 3) throw new Error("Unable to create '.git/shallow.lock'");
      return "ok";
    };
    expect(retryOnShallowLock(locked, 5, 1)).toBe("ok");
    expect(calls).toBe(3);
    let others = 0;
    expect(() =>
      retryOnShallowLock(
        () => {
          others++;
          throw new Error("could not resolve host");
        },
        5,
        1
      )
    ).toThrow("could not resolve host");
    expect(others).toBe(1);
  });

  it("an unreadable main ledger fails in CI and skips only locally", () => {
    expect(whenBaseUnreadable({ CI: "true" })).toBe("fail");
    expect(whenBaseUnreadable({ CI: "1" })).toBe("fail");
    expect(whenBaseUnreadable({})).toBe("skip");
    expect(whenBaseUnreadable({ CI: "false" })).toBe("skip");
    expect(parseLedgerSource("const x = 1;")).toBeNull();
    expect(parseBaseSource("const x = 1;")).toBeNull();
  });

  it("the scan sees every pool-handle spelling, never a transaction (non-vacuous)", () => {
    const seen = (code: string) => code.match(POST_COMMIT_OWE)?.length ?? 0;
    for (const call of [
      "await oweAndDispatch({",
      "await oweEvent(db, {",
      "await oweEvents(db, [",
      "await oweEvent(this.db, {",
      "await oweEvent(await getDb(), {",
      "await oweEvents(getDb(), [",
    ]) {
      expect(seen(call), call).toBe(1);
    }
    for (const call of [
      "await oweEvent(tx, {",
      "await oweEvent(dbTx, {",
      "await oweEvent(this.tx, {",
    ]) {
      expect(seen(call), call).toBe(0);
    }
  });

  it("every post-commit owe is in the ledger, at its exact count", () => {
    const unlisted = [...found.entries()]
      .filter(([file]) => !(file in POST_COMMIT_OWE_LEDGER))
      .map(([file, n]) => `${file}: ${n}`);
    expect(
      unlisted,
      "a fact owed after its write committed: owe it in the write's transaction (oweEvent(tx, …)) and deliver after commit (dispatchOwed)"
    ).toEqual([]);
    for (const [file, allowed] of Object.entries(POST_COMMIT_OWE_LEDGER)) {
      expect(
        found.get(file) ?? 0,
        `${file}: the ledger is exact and shrink-only: when debt is paid, append a dated line with the lower count (0 = paid); never raise it`
      ).toBe(allowed);
    }
  });
});

describe("an owe-only transaction shares its transaction with no write", () => {
  it("the scan sees both spellings and ignores a transaction with other work (non-vacuous)", () => {
    const seen = (code: string) => countOweOnlyTransactions(code);
    for (const code of [
      "await db.transaction((tx) => oweEvent(tx, { a: f(1) }));",
      "await db.transaction(async (tx) => oweEvents(tx, [x]));",
      "await db.transaction((tx) =>\n  oweNudgePosted(tx, i)\n);",
      "await db.transaction(async (tx) => { return oweEvent(tx, { a: 1 }); });",
      "await db.transaction(async (tx) => { await oweEvent(tx, f(a, b)); })",
    ]) {
      expect(seen(code), code).toBe(1);
    }
    for (const code of [
      "await db.transaction(async (tx) => { await tx.insert(t).values(v); return oweEvent(tx, f); });",
      "await db.transaction(async (tx) => { await oweEvent(tx, f); await tx.update(t).set(s); });",
      "await db.transaction((tx) => doWork(tx, oweEvent(tx, f)));",
      "const owed = await oweEvent(tx, f);",
    ]) {
      expect(seen(code), code).toBe(0);
    }
  });

  it("every owe-only transaction is named in the ledger, at its exact count", () => {
    const found = oweOnlyTransactions();
    const unlisted = [...found.entries()]
      .filter(([file]) => !(file in OWE_ONLY_TRANSACTIONS))
      .map(([file, n]) => `${file}: ${n}`);
    expect(
      unlisted,
      "a transaction whose only work is the owe: owe the fact in the transaction of the write it describes; name it in OWE_ONLY_TRANSACTIONS only when there is no write"
    ).toEqual([]);
    for (const [file, { count, why }] of Object.entries(
      OWE_ONLY_TRANSACTIONS
    )) {
      expect(why.length, `${file}: a reason`).toBeGreaterThan(10);
      expect(
        found.get(file) ?? 0,
        `${file}: the owe-only ledger is exact`
      ).toBe(count);
    }
  });
});
