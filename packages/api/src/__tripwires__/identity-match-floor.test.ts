/**
 * TRIPWIRE — a strong identity match follows the record floor by default.
 *
 * `resolveIdentity` filters its strong match by what `userId` may read. A
 * caller that asks for the pod-wide answer passes `podWideBecause`; each one
 * is listed here with what it does with a record the person may not read.
 *
 * Does NOT cover: an indexed signal table read that skips the resolver.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const PACKAGES = fileURLToPath(new URL("../../..", import.meta.url));

const POD_WIDE: Record<string, string> = {
  "api/src/services/capabilities/send-recipient-consent.ts":
    "refuses the send; names nothing unless readable; writes nothing",
  "api/src/services/connectors/sender-conversation.ts":
    "only finds the asker's own existing conversation by the key an earlier delivery used; the record is never returned, bound or named",
};

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sources(path, out);
    else if (/\.tsx?$/.test(name) && !/\.(test|d)\.tsx?$/.test(name))
      out.push(path);
  }
  return out;
}

describe("TRIPWIRE: pod-wide identity matches are named", () => {
  const files = ["api/src", "database/src", "jobs/src"].flatMap((d) =>
    sources(join(PACKAGES, d))
  );
  const read = new Map(
    files.map((f) => [relative(PACKAGES, f), readFileSync(f, "utf8")])
  );

  it("walks the callers (non-vacuous)", () => {
    const callers = [...read].filter(([, src]) =>
      /\bresolveIdentity\(/.test(src)
    );
    expect(callers.length).toBeGreaterThan(15);
  });

  it("lists every caller that asks for the pod-wide answer", () => {
    const asking = [...read]
      .filter(([, src]) => /\bpodWideBecause:\s*["'`]/.test(src))
      .map(([file]) => file);
    expect(asking.sort()).toEqual(Object.keys(POD_WIDE).sort());
  });
});
