/**
 * TRIPWIRE — `synap_needs_you` says where a proposed decision shows up.
 *
 * `synap_create_entity` says that a `decision` created `proposed` is the
 * person's to accept or reject on the decision itself (founder D1, 21 Dec
 * 2026): its needs-you row is DERIVED from its status (an `access-request`
 * row in `count.requests`, `proposed-decisions.ts`), and only a decision with
 * real alternatives is asked as a choose card (the decision-ask reactor files
 * ONE owed slot with `blockedReason: 'decision'`, in `count.blocked`).
 * `count.decisions` counts pending PROPOSAL clusters (`countNeedsYou`). On 21
 * Nov 2026 an agent read `"decisions":0` after creating 5 proposed decisions
 * and reported that none had asked, though all 5 were open asks (pod document
 * 3b31c596, item 4).
 *
 * So the needs_you description names all three, and the wait kind it names
 * is the one the slot's reason really maps to (`WAIT_KIND_FROM.blockedReason`).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { WAIT_KIND_FROM } from "@synap-core/types/units";

const here = dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(
  readFileSync(
    resolve(here, "../routers/mcp/tools/mcp-tools.manifest.json"),
    "utf8"
  )
) as { tools: Array<{ name: string; description: string }> };

const description = (name: string): string => {
  const tool = manifest.tools.find((t) => t.name === name);
  expect(tool, `${name} is in the manifest`).toBeDefined();
  return tool!.description;
};

describe("tripwire: needs_you teaches where a proposed decision asks", () => {
  it("create_entity says a proposed decision is the person's, asked only with real alternatives", () => {
    const text = description("synap_create_entity");
    expect(text).toContain(
      "`decisionStatus:'proposed'` is the person's to accept or reject, on the decision itself"
    );
    expect(text).toContain("With real alternatives it ASKS them to choose");
    expect(text).not.toContain("ASKS the person automatically");
  });

  it("needs_you says count.decisions is proposals, and where the ask is", () => {
    const text = description("synap_needs_you");
    expect(text).toContain("`count.decisions` is pending proposals only");
    expect(text).toContain(
      "a row derived from its status (`count.requests`, its door the decision)"
    );
    expect(text).toContain(
      `owed-slot row (\`waitKind: '${WAIT_KIND_FROM.blockedReason.decision}'\`, in \`count.blocked\`)`
    );
  });
});
