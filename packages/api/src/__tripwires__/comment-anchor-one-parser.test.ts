/**
 * TRIPWIRE — every reader of a STORED comment anchor goes through the ONE
 * parser, and every anchor kind has a sample.
 *
 * A comment thread's root carries `messages.metadata.anchor`. Five kinds live
 * in rooms today (`COMMENT_ANCHOR_KINDS` in `@synap-core/types/comment-anchor`:
 * proposal, document, entity, session_slot, session), several in ONE room (a
 * session room holds proposal, slot and screen-comment threads). A reader
 * that parses an anchor with one schema of its own silently misreads the
 * others the day a kind is added (plan bef48f0d, "Effects to watch": one
 * shared parser, with a tripwire that every reader handles each kind).
 *
 * WHAT IT PROVES.
 *   1. Every non-test source file of `packages/api/src`, `apps/pod-admin` and
 *      `packages/types/src` that READS a stored anchor (SQL `->'anchor'` /
 *      `->>'anchor'`, or `(… metadata …)?.anchor`) also calls
 *      `readCommentAnchor`. The scanned set is DERIVED from the tree, and the
 *      scan must find the known readers (`comments.ts`, `slot-thread.ts`,
 *      `session-changes.ts`), so a pattern that matches nothing fails.
 *   2. Every kind has a typed sample (`SAMPLES` is keyed by
 *      `CommentAnchorKind`: a new kind is a type error here until it has
 *      one), each sample is classified as ITS kind, and no sample satisfies
 *      two schemas (the "exactly one" the parser promises).
 *
 * WHAT IT DOES NOT SEE. A reader outside these three trees (synap-app's
 * intake-room, the bridge): they import the same parser from the types
 * package. A reader that reads the anchor through a shape this scan does not
 * match (destructuring `metadata` first): name it here when one appears.
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { z } from "zod";
import {
  COMMENT_ANCHOR_KINDS,
  COMMENT_ANCHOR_SCHEMAS,
  readCommentAnchor,
  type CommentAnchorKind,
} from "@synap-core/types/comment-anchor";

const HERE = dirname(fileURLToPath(import.meta.url));
const API_SRC = resolve(HERE, "..");
const BACKEND = resolve(API_SRC, "../../..");
const ROOTS = [
  API_SRC,
  join(BACKEND, "apps/pod-admin"),
  join(BACKEND, "packages/types/src"),
];
const SKIP_DIRS = new Set(["node_modules", "dist", ".next", ".turbo", "out"]);

function sourceFiles(dir: string, acc: string[] = []): string[] {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    // A root that is missing is a broken scan, never "no readers".
    throw new Error(`comment-anchor tripwire: cannot read ${dir}: ${err}`);
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name) || entry.name === "__tests__") continue;
    const p = join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(p, acc);
    else if (
      /\.(ts|tsx)$/.test(entry.name) &&
      !/\.test\.tsx?$/.test(entry.name) &&
      !entry.name.endsWith(".d.ts")
    ) {
      acc.push(p);
    }
  }
  return acc;
}

/** A READ of a stored anchor: SQL on the JSONB, or the metadata cast read. */
const READS = [
  /->>?\s*'anchor'/,
  /\bmetadata\b[^;\n]{0,60}\)\s*\??\.\s*anchor\b/,
];

const readers = ROOTS.flatMap((root) => sourceFiles(root))
  .filter((f) => READS.some((re) => re.test(readFileSync(f, "utf8"))))
  .map((f) => relative(BACKEND, f))
  .sort();

describe("tripwire: a stored comment anchor is read through readCommentAnchor", () => {
  it("the scan finds the known readers (it can see what it guards)", () => {
    for (const known of [
      "packages/api/src/services/comments/comments.ts",
      "packages/api/src/services/focus-sessions/slot-thread.ts",
      "packages/api/src/services/focus-sessions/session-changes.ts",
    ]) {
      expect(readers).toContain(known);
    }
  });

  it("every file that reads a stored anchor calls readCommentAnchor", () => {
    const offenders = readers.filter(
      (rel) =>
        !/\breadCommentAnchor\s*\(/.test(
          readFileSync(join(BACKEND, rel), "utf8")
        )
    );
    expect(offenders).toEqual([]);
  });
});

const SESSION = "6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b";
const OTHER = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

/** One sample per kind: keyed by the kind, so a new kind fails the build. */
const SAMPLES: {
  [K in CommentAnchorKind]: z.input<(typeof COMMENT_ANCHOR_SCHEMAS)[K]>;
} = {
  proposal: { proposalId: OTHER, opRef: "$rel3", contentVersion: 2 },
  document: { kind: "document", documentId: OTHER, quote: "the plan" },
  entity: { kind: "entity", entityId: OTHER, field: "status" },
  view: { kind: "view", viewId: OTHER, screenshot: SESSION },
  session_slot: {
    kind: "session_slot",
    sessionId: SESSION,
    label: "Stripe account",
    askFingerprint: "abc123",
  },
  session: {
    kind: "session",
    sessionId: SESSION,
    screen: {
      shown: { kind: "page" },
      route: "/display/board?pack=local",
      build: { source: "local-pack", version: "0.4.1" },
      viewport: { w: 1440, h: 900 },
    },
  },
};

describe("tripwire: every comment anchor kind has a sample, read as exactly one kind", () => {
  it("the kinds are the samples' keys (no kind without a sample)", () => {
    expect([...COMMENT_ANCHOR_KINDS].sort()).toEqual(
      Object.keys(SAMPLES).sort()
    );
  });

  it.each(COMMENT_ANCHOR_KINDS)(
    "%s: classified as itself, and satisfies no other schema",
    (kind) => {
      const sample = SAMPLES[kind];
      expect(readCommentAnchor(sample)?.kind).toBe(kind);
      const matching = COMMENT_ANCHOR_KINDS.filter(
        (k) => COMMENT_ANCHOR_SCHEMAS[k].safeParse(sample).success
      );
      expect(matching).toEqual([kind]);
    }
  );
});
