/**
 * TRIPWIRE — the skill that teaches agents how to connect a capability
 * (`skills/synap-market/connect-a-capability.md`, served as
 * `system/synap-market/connect-a-capability`) says what the runtime does.
 *
 * Lane A2 of the capability-auth audit (30 Nov 2026): before it, nothing on the
 * pod documented the credentialRef schemes, so an agent copied a catalog file
 * or guessed. A skill that drifts from the runtime is that same guess, written
 * down. Pinned here:
 *
 *   1. The scheme table lists EXACTLY the schemes the dispatcher resolves.
 *      The set is `CREDENTIAL_REF_SCHEMES` (@synap-core/types
 *      capability-manifest), never hand-listed here: the runtime's
 *      `SCHEME_HANDLERS` is typed `Record<CredentialRefScheme, …>`, so a
 *      handler and that list cannot differ without a type error (the Release
 *      gate's typecheck, not this test, holds that half). A new scheme fails
 *      this test until the skill teaches it, and a row for a scheme with no
 *      handler fails it too.
 *   2. The first-call error the skill quotes is the sentence the dispatcher
 *      builds from that same set.
 *   3. The API-key example IS the `market.scaffold` output (`auth: "api-key"`)
 *      for slug `acme`, so the skill and the scaffold cannot diverge; both
 *      JSON examples parse through the pod's install door schema
 *      (`CapabilityDefinitionSchema`, the rule the control plane copies at
 *      publish) and every credentialRef in them resolves to a vault entry or a
 *      known scheme.
 *   4. The assembled `synap-market/SKILL.md` carries the topic (a rebuild that
 *      was never run is caught) and `_order.txt` lists it.
 *
 * WHAT IT CANNOT SEE: the prose (who holds the secret, what the person does)
 * is reviewed, not tested; the control plane's own error strings quoted in the
 * skill live in another repo and are not pinned here; the table is parsed by
 * its first cell only (a row whose first cell is not one backticked
 * `scheme://` is not a scheme row).
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { CREDENTIAL_REF_SCHEMES } from "@synap-core/types/capability-manifest";
import { CapabilityDefinitionSchema } from "../routers/hub-protocol/rest/capabilities.js";
import {
  buildPackageSkeleton,
  CONNECT_A_CAPABILITY_SKILL,
} from "../services/capabilities/market-scaffold.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const PKG_DIR = resolve(HERE, "../../../../skills/synap-market");
const TOPIC = resolve(PKG_DIR, "connect-a-capability.md");

/** The rows of the first table under `## Pick the connection kind`, by scheme. */
function tableSchemes(markdown: string): string[] {
  const start = markdown.indexOf("## Pick the connection kind");
  if (start < 0) return [];
  const rest = markdown.slice(start);
  const end = rest.indexOf("\n## ", 5);
  const section = end < 0 ? rest : rest.slice(0, end);
  const out: string[] = [];
  for (const line of section.split("\n")) {
    const m = /^\|\s*`([a-z][a-z0-9+.-]*):\/\/`\s*\|/.exec(line.trim());
    if (m) out.push(m[1]!);
  }
  return out;
}

function jsonBlocks(markdown: string): unknown[] {
  return [...markdown.matchAll(/```json\n([\s\S]*?)\n```/g)].map((m) =>
    JSON.parse(m[1]!)
  );
}

type Cap = {
  vault?: Array<{ ref: string }>;
  tools?: Array<{ credentialRef?: string }>;
};

describe("connect-a-capability skill matches the runtime", () => {
  const skill = readFileSync(TOPIC, "utf8");

  it("NON-VACUITY: the runtime has schemes, the skill exists, the parser can see a row", () => {
    expect(CREDENTIAL_REF_SCHEMES.length).toBeGreaterThanOrEqual(3);
    expect(CREDENTIAL_REF_SCHEMES).toContain("vault");
    expect(
      tableSchemes(
        "## Pick the connection kind\n\n| Scheme | x |\n| --- | --- |\n| `vault://` | y |\n"
      )
    ).toEqual(["vault"]);
    // The ref the scaffold reply sends agents to is this file.
    expect(CONNECT_A_CAPABILITY_SKILL).toBe(
      "system/synap-market/connect-a-capability"
    );
  });

  it("the scheme table lists exactly the schemes SCHEME_HANDLERS resolves", () => {
    const rows = tableSchemes(skill);
    expect(rows.length).toBeGreaterThan(0);
    expect(new Set(rows).size, "a scheme row is duplicated").toBe(rows.length);
    expect([...rows].sort()).toEqual([...CREDENTIAL_REF_SCHEMES].sort());
  });

  it("quotes the dispatcher's unsupported-scheme sentence as it is built", () => {
    const supported = `Supported: ${CREDENTIAL_REF_SCHEMES.map((s) => `${s}://`).join(", ")}.`;
    expect(skill).toContain(`Unsupported provider scheme. ${supported}`);
  });

  it("the API-key example is the market.scaffold api-key output, and both examples install", () => {
    const blocks = jsonBlocks(skill);
    expect(blocks.length).toBe(2);
    const scaffolded = JSON.parse(
      buildPackageSkeleton("acme", "capability", "api-key").body
    ).definition.capability;
    expect(blocks[0]).toEqual(scaffolded);

    for (const block of blocks) {
      const parsed = CapabilityDefinitionSchema.safeParse(block);
      expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
      const cap = block as Cap;
      const vaultRefs = new Set((cap.vault ?? []).map((v) => v.ref));
      const refs = (cap.tools ?? []).map((t) => t.credentialRef);
      expect(refs.length).toBeGreaterThan(0);
      for (const ref of refs) {
        const scheme = /^([a-z][a-z0-9+.-]*):\/\//.exec(ref ?? "")?.[1];
        expect(
          vaultRefs.has(ref ?? "") ||
            (scheme !== undefined &&
              (CREDENTIAL_REF_SCHEMES as readonly string[]).includes(scheme)),
          `credentialRef ${ref} resolves to nothing`
        ).toBe(true);
      }
    }
    // One example per authored kind: a vault key, then a Nango connection.
    expect((blocks[0] as Cap).tools?.[0]?.credentialRef).toBe("apiKeySecret");
    expect((blocks[1] as Cap).tools?.[0]?.credentialRef).toMatch(/^nango:\/\//);
  });

  it("the package assembles it: _order.txt lists it and SKILL.md was rebuilt", () => {
    const order = readFileSync(resolve(PKG_DIR, "_order.txt"), "utf8")
      .split("\n")
      .map((l) => l.trim());
    expect(order).toContain("connect-a-capability.md");
    expect(existsSync(resolve(PKG_DIR, "SKILL.md"))).toBe(true);
    const assembled = readFileSync(resolve(PKG_DIR, "SKILL.md"), "utf8");
    expect(assembled).toContain(skill.replace(/\s*$/, ""));
  });
});
