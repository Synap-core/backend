import { describe, it, expect } from "vitest";
import { existsSync, readFileSync, readdirSync } from "fs";
import { join } from "path";
import { pickProviderTemplate } from "../connectors/provider-template.js";

/**
 * WAVE-6 invariants:
 *   (a) adding a provider must NOT require a code change — a connected
 *       provider installs the catalog capability whose tool connects through
 *       `nango://<provider>` (`pickProviderTemplate`), never a name guess: the
 *       old `nango-<provider>` convention matched only `nango-google`, so
 *       Notion, Canva, Slack, Dropbox and Shopify connected as bare tools
 *       (finding fd4fba37).
 *   (b) agents must be able to tell "connected" from "needs connection" — the
 *       capability read-model carries a `connection` field for provider tools and
 *       the MCP runnable projection gates `enabled` on it.
 */

const registrySrc = readFileSync(
  new URL("../services/capabilities/capability-registry.ts", import.meta.url),
  "utf-8"
);
// Router-decomposition Wave 7 moved `synap_list_capabilities` out of
// `adapter.ts`'s switch into its own domain file.
const mcpSrc = readFileSync(
  new URL("../routers/mcp/handlers/capability.ts", import.meta.url),
  "utf-8"
);

describe("tripwire: providers are data-driven, not hardcoded", () => {
  it("every catalog capability that connects through a Nango provider is the one that provider installs", () => {
    // The catalog home, beside synap-backend (CI and the devbox lay it out
    // there). The set is DERIVED from the manifests, never a hand list.
    const dir = join(
      import.meta.dirname,
      "../../../../../synap-app/packages/workspace-templates/capabilities"
    );
    expect(
      existsSync(dir),
      `cannot see the catalog at ${dir}: synap-app must sit beside synap-backend`
    ).toBe(true);
    const templates = readdirSync(dir)
      .filter((f) => f.endsWith(".capability.json"))
      .map((f) => {
        const m = JSON.parse(readFileSync(join(dir, f), "utf-8")) as {
          meta: { slug: string };
          spec: unknown;
        };
        // The catalog address a pod reads a capability by is its slug.
        return { key: m.meta.slug, definition: m.spec };
      });
    const declared: Array<[string, string]> = [];
    for (const t of templates) {
      const providers = new Set(
        [
          ...JSON.stringify(
            (t.definition as { tools?: unknown }).tools ?? []
          ).matchAll(/"nango:\/\/([A-Za-z0-9_.-]+)"/g),
        ].map((m) => m[1]!)
      );
      for (const p of providers) declared.push([p, t.key]);
    }
    // Non-vacuous: Google, Notion, Slack... connect through Nango. CI reads the
    // catalog at the app-bases pin (sibling-pins.json), which can predate a
    // capability (the 1 Dec pin has no `github`): name only long-standing ones.
    expect(declared.length).toBeGreaterThanOrEqual(5);
    expect(declared.map(([p]) => p)).toEqual(
      expect.arrayContaining(["google", "notion"])
    );
    for (const [provider, key] of declared) {
      expect(pickProviderTemplate(provider, templates), provider).toEqual({
        status: "found",
        key,
      });
    }
  });

  it("the connect apply and the sync-kinds read resolve a provider through that one derivation", () => {
    for (const file of ["materialize-tools.ts", "sync-kinds.ts"]) {
      const src = readFileSync(
        new URL(`../connectors/${file}`, import.meta.url),
        "utf-8"
      );
      expect(src, file).toMatch(/pickProviderTemplate\(provider, catalog\)/);
      expect(src, file).not.toMatch(/nango-\$\{/);
    }
  });

  it("materialize no longer hard-gates on a per-provider map entry", () => {
    const mat = readFileSync(
      new URL("../connectors/materialize-tools.ts", import.meta.url),
      "utf-8"
    );
    // The old `if (!templateKey) continue;` short-circuit (which skipped every
    // provider not in the map) must be gone.
    expect(mat).not.toContain("if (!templateKey) continue");
  });
});

describe("tripwire: agents can see connection state", () => {
  it("the registry populates a connection field for provider tools", () => {
    expect(registrySrc).toContain("connectedProviderToolIds");
    expect(registrySrc).toMatch(/connection:\s*\{/);
    expect(registrySrc).toContain("required: true");
  });

  it("MCP list door forwards the integration's `connection` field unfiltered", () => {
    // WAVE-7 UPDATE: the `b32b606d` router-decomposition split moved
    // `synap_list_capabilities` from a flat, hand-computed `enabled` /
    // `needsConnection` action projection (the tokens this test used to
    // assert on) to the sectioned `sections.integrations` view built by
    // `sectionCapabilities` (capability-registry.ts). That view still carries
    // the SAME signal per integration — `connection: { required, connected,
    // provider }` (asserted on `registrySrc` above) — so an agent can still
    // tell "connected" from "needs connection"; only the derived boolean
    // token is gone, not the underlying fact. Assert the door forwards that
    // section verbatim instead of stripping the field back out.
    expect(mcpSrc).toContain("integrations: sections.integrations");
  });
});
