/**
 * No raw server error as a person's words on the connect, key and consent
 * screens (P2 slice 7; research p2 §B.9).
 *
 * tRPC hands a page zod issue arrays, SQL fragments and stack lines as
 * `error.message`. On the screens where a person connects an account, makes
 * or reviews a key, or consents to an app, that text reached toasts and JSX
 * verbatim in ~20 places. The words a person reads come from `readableError`
 * (one short plain sentence, else nothing) or `personError` (that, else the
 * catalog's "try again"); the raw text may still sit in an `ErrorNote`
 * `detail` disclosure (`detail={…}`), or feed a classifier
 * (`classify(err.message)`), which this does not match.
 *
 * Matched (on one line): a toast `description:`/`title:`, a `message:`
 * field, a `setError(...)`, a `{...}` JSX child or prop, or an
 * `err instanceof Error ? err.message` fallback, whose value is an error's
 * bare `.message`.
 *
 * The scanned set is DERIVED from the screen folders below (every non-test
 * source file in them). Files another lane is rewriting right now (PA-1's
 * consent, device-approval, agent-approval and key-card screens) are listed
 * in `NOT_YET` with their reason; that ledger may only shrink: an entry that
 * no longer matches fails, so it is removed when its file is fixed.
 */
import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const APP_ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");

/** The connect, key and consent screens. */
const SCREENS = [
  "app/accounts",
  "app/_lib/connect",
  "app/_lib/secret",
  "app/connect",
  "app/oauth",
  "app/approve-agent",
  "app/approve-agents",
  "app/device",
  "app/keys",
  "app/connection-requests",
  "app/my-connections",
  "app/my-vault",
  "app/(admin)/keys",
  "app/(admin)/sources",
  "app/(admin)/review/_lib/ask-answer.tsx",
  "app/(admin)/review/_lib/secret-provide.tsx",
  "app/proposal/[id]/SetupHandOver.tsx",
];

/** Rewritten by lane PA-1 (agent access chooser) in the same wave. */
const NOT_YET: Readonly<Record<string, string>> = {
  "app/connect/ConnectForm.tsx": "PA-1 owns the new-key card on /connect",
  "app/oauth/consent/ConsentForm.tsx": "PA-1 owns OAuth consent",
  "app/approve-agent/[keyId]/AgentConnectDecision.tsx":
    "PA-1 owns the agent approval",
  "app/approve-agents/ApproveBatchForm.tsx": "PA-1 owns the agent approval",
};

const RAW = [
  // a toast's description / title, or a `message:` field
  /\b(description|title|message):\s*[\w.?]*\b(err|error|e)\??\.message\b/,
  // a JSX child or prop
  /\{\s*[\w.?]*\b(err|error)\??\.message\s*\}/,
  // `err instanceof Error ? err.message : …` handed on as words
  /\b(err|e)\s+instanceof\s+Error\s*\?\s*(err|e)\.message\b/,
  // setError(err.message), setNote(x.error.message): a state shown as words
  /\bset[A-Z]\w*\(\s*[\w.?]*\b(err|error)\??\.message\b/,
  // a template literal splicing it into a sentence
  /\$\{\s*[\w.?]*\b(err|error)\??\.message\s*\}/,
];

function sourceFiles(path: string): string[] {
  const abs = join(APP_ROOT, path);
  if (!existsSync(abs)) return [];
  if (statSync(abs).isFile()) return [abs];
  const out: string[] = [];
  for (const entry of readdirSync(abs, { withFileTypes: true })) {
    const p = join(abs, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(relative(APP_ROOT, p)));
    else if (
      /\.(ts|tsx)$/.test(entry.name) &&
      !/\.test\.tsx?$/.test(entry.name)
    )
      out.push(p);
  }
  return out;
}

function rawSites(file: string): string[] {
  return readFileSync(join(APP_ROOT, file), "utf8")
    .split("\n")
    .flatMap((line, i) =>
      RAW.some((re) => re.test(line)) &&
      // The pod's sentence through the door, or the raw text kept as an
      // ErrorNote's `detail` disclosure (never the headline).
      !/readableError\(|personError\(|\bdetail=\{/.test(line)
        ? [`${file}:${i + 1}: ${line.trim()}`]
        : []
    );
}

describe("no raw error words on connect, key and consent screens", () => {
  const files = SCREENS.flatMap(sourceFiles).map((f) => relative(APP_ROOT, f));

  it("scans the screens (non-vacuity)", () => {
    expect(files.length).toBeGreaterThan(30);
    expect(files).toContain("app/accounts/connect/_lib/accounts-connect.tsx");
  });

  it("can still see a raw error where one is written", () => {
    expect(rawSites("app/connect/ConnectForm.tsx").length).toBeGreaterThan(0);
  });

  it("says no raw error.message to a person outside the ledger", () => {
    const strays = files.filter((f) => !(f in NOT_YET)).flatMap(rawSites);
    expect(strays).toEqual([]);
  });

  it("the ledger only shrinks: each entry still has a raw site", () => {
    const fixed = Object.keys(NOT_YET).filter(
      (f) => !existsSync(join(APP_ROOT, f)) || rawSites(f).length === 0
    );
    expect(fixed).toEqual([]);
  });
});
