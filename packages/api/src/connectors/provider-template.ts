/**
 * Which catalog capability a connected Nango provider installs.
 *
 * ONE derivation, read from the catalog itself: the capability whose tool
 * connects through `nango://<provider>` (on the tool, or on one of its ways to
 * connect, `methods[]`). Never a name convention: the old `nango-<provider>`
 * guess matched only `nango-google`, so connecting Notion, Canva, Slack,
 * Dropbox or Shopify (catalog keys `notion`, `canva`, ...) found nothing and
 * left a bare tool with no verbs (finding fd4fba37).
 *
 * The catalog read is the OFFICIAL list (`fetchCPCapabilityTemplates`: the
 * pod's official catalog cache, the CP list on a cold boot); the definition
 * that is applied is still read by key through `fetchCPCapabilityTemplate`,
 * which admits only a signed official definition.
 */

type ToolLike = {
  credentialRef?: unknown;
  config?: { providerConfigKey?: unknown } | null;
  methods?: unknown;
};

/** A tool (or one of its ways to connect) connects through this Nango provider. */
export function toolConnectsThroughProvider(
  tool: unknown,
  provider: string
): boolean {
  if (!tool || typeof tool !== "object") return false;
  const t = tool as ToolLike;
  if (t.credentialRef === `nango://${provider}`) return true;
  if (t.config?.providerConfigKey === provider) return true;
  return (
    Array.isArray(t.methods) &&
    t.methods.some((m) => toolConnectsThroughProvider(m, provider))
  );
}

/** The tools of a capability definition that connect through this provider. */
export function toolsForProvider(
  definition: unknown,
  provider: string
): unknown[] {
  const tools = (definition as { tools?: unknown } | null)?.tools;
  return Array.isArray(tools)
    ? tools.filter((t) => toolConnectsThroughProvider(t, provider))
    : [];
}

export type ProviderTemplateResolution =
  | { status: "found"; key: string }
  | { status: "none" }
  | { status: "ambiguous"; keys: string[] };

/**
 * Pure: the catalog capability a provider's connection installs. Exactly one
 * capability declaring the provider is `found`; two or more are `ambiguous`
 * (none is applied: a connection never installs a capability picked by chance;
 * the catalog tripwire keeps the shipped catalog at one per provider).
 */
export function pickProviderTemplate(
  provider: string,
  templates: ReadonlyArray<{ key: string; definition: unknown }>
): ProviderTemplateResolution {
  const keys = [
    ...new Set(
      templates
        .filter((t) => toolsForProvider(t.definition, provider).length > 0)
        .map((t) => t.key)
    ),
  ].sort();
  if (keys.length === 0) return { status: "none" };
  if (keys.length === 1) return { status: "found", key: keys[0]! };
  return { status: "ambiguous", keys };
}
