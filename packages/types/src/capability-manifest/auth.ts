/**
 * How a capability's tools authenticate: ONE rule for the pod's install, the
 * install card and the control plane's publish check (capability auth audit
 * ac781d9c, founder 30 Nov 2026).
 *
 * A tool's `credentialRef` is one of:
 *   - `<scheme>://<target>`, where the scheme is one the pod's runtime calls
 *     ({@link CREDENTIAL_REF_SCHEMES}: the runtime's `SCHEME_HANDLERS` table in
 *     `@synap/api` connectors/external-dispatch.ts is typed over this list, so
 *     the two cannot differ);
 *   - the bare `ref` of one of the definition's own `vault[]` entries (the
 *     installer swaps it for the created `vault://<id>`).
 * Anything else installs a tool that fails at its first call, so it is refused
 * before anything is written ({@link capabilityAuthProblems}).
 *
 * A tool may also declare `authBinding` (whose credential it runs with,
 * default `static`) and `scopes` (what the login will be allowed to do, shown
 * to the person; nothing enforces them).
 *
 * Pure (zod only): no database, no Node API.
 */

import { z } from "zod";

/** The ref schemes the pod's runtime can call. One entry per runtime handler. */
export const CREDENTIAL_REF_SCHEMES = ["nango", "vault", "mcp"] as const;
export type CredentialRefScheme = (typeof CREDENTIAL_REF_SCHEMES)[number];

const SCHEME_HELP: Record<CredentialRefScheme, string> = {
  nango: "nango://<provider> (an OAuth connection through the pod's Nango)",
  vault: "vault://<secret id> (a key already in the pod's vault)",
  mcp: "mcp://<server slug> (an MCP server this capability registers)",
};

/**
 * Whose credential a tool runs with (the `tools.auth_binding` column).
 *   static     the tool's own `credentialRef`. DEFAULT.
 *   per_user   the acting person's own vault key for this capability.
 *   per_agent  the acting agent's own vault key.
 *   per_entity the run's subject entity's vault key (e.g. one per client).
 */
export const TOOL_AUTH_BINDINGS = [
  "static",
  "per_user",
  "per_agent",
  "per_entity",
] as const;
export type ToolAuthBinding = (typeof TOOL_AUTH_BINDINGS)[number];
export const toolAuthBindingSchema = z.enum(TOOL_AUTH_BINDINGS);

/** What the login will be allowed to do, as the provider names it. Display only. */
export const toolScopesSchema = z.array(z.string().min(1));

const SCHEME_RE = /^([a-z][a-z0-9+.-]*):\/\/(.*)$/is;

/**
 * Split a ref into its scheme (lower-cased) and target, or null when it has
 * no `<scheme>://` prefix (then it is a template-local `vault[]` ref). The
 * runtime dispatches on this same parse.
 */
export function parseCredentialRef(
  ref: string
): { scheme: string; target: string } | null {
  const m = SCHEME_RE.exec(ref);
  return m ? { scheme: m[1]!.toLowerCase(), target: m[2]! } : null;
}

export function isCredentialRefScheme(
  scheme: string
): scheme is CredentialRefScheme {
  return (CREDENTIAL_REF_SCHEMES as readonly string[]).includes(scheme);
}

/** The part of a capability definition this rule reads. Loose on purpose: it runs on raw manifests. */
export interface CapabilityAuthSource {
  vault?: ReadonlyArray<{ ref?: unknown } | null | undefined> | null;
  tools?: ReadonlyArray<
    | {
        name?: unknown;
        credentialRef?: unknown;
        authBinding?: unknown;
        scopes?: unknown;
      }
    | null
    | undefined
  > | null;
  mcpServers?: ReadonlyArray<
    | { slug?: unknown; auth?: { credentialRef?: unknown } | null }
    | null
    | undefined
  > | null;
}

export interface CapabilityAuthProblem {
  /** Relative to the definition, e.g. `tools[0].credentialRef`. */
  path: string;
  /** Says which tool, which ref, what is allowed and how to fix it. */
  message: string;
}

function allowedText(
  vaultRefs: string[],
  allowed: readonly CredentialRefScheme[]
): string {
  const local =
    vaultRefs.length > 0
      ? `the ref of one of this capability's vault[] entries (${vaultRefs
          .map((r) => `"${r}"`)
          .join(", ")})`
      : "the ref of a vault[] entry this capability declares (it declares none)";
  return `${allowed.map((s) => SCHEME_HELP[s]).join(", ")}, or ${local}`;
}

/**
 * One ref against the rule; null when it is valid. `allowed` narrows the
 * schemes for a field that takes fewer: an MCP server's `auth` sends a vault
 * key as a header, so only `vault://` (or a `vault[]` ref) works there.
 */
function refProblem(
  ref: string,
  owner: string,
  vaultRefs: string[],
  allowed: readonly CredentialRefScheme[] = CREDENTIAL_REF_SCHEMES
): string | null {
  if (ref.trim() === "")
    return `${owner}: credentialRef is empty. Use ${allowedText(vaultRefs, allowed)}, or remove credentialRef if it needs no credential.`;
  // A raw manifest (the control plane's publish) still carries `{{param}}`;
  // the pod runs this check again on the interpolated definition.
  if (ref.includes("{{")) return null;
  const parsed = parseCredentialRef(ref);
  if (parsed) {
    if (!isCredentialRefScheme(parsed.scheme))
      return `${owner}: credentialRef "${ref}" uses the scheme "${parsed.scheme}://", which this pod cannot call. Use ${allowedText(vaultRefs, allowed)}.`;
    if (!allowed.includes(parsed.scheme))
      return `${owner}: credentialRef "${ref}" uses "${parsed.scheme}://", which this field cannot use. Use ${allowedText(vaultRefs, allowed)}.`;
    if (parsed.target.trim() === "")
      return `${owner}: credentialRef "${ref}" names nothing after "${parsed.scheme}://". Use ${SCHEME_HELP[parsed.scheme]}.`;
    return null;
  }
  if (vaultRefs.includes(ref)) return null;
  return `${owner}: credentialRef "${ref}" matches no vault[] entry of this capability. Use ${allowedText(vaultRefs, allowed)}; or add a vault[] entry whose ref is "${ref}".`;
}

/**
 * Every auth problem of one capability definition, all at once (empty = valid):
 * a `credentialRef` (of a tool, or of an MCP server's `auth`) that names no
 * known scheme and no `vault[]` entry (an MCP server's `auth` takes only a
 * vault key: `vault://` or a `vault[]` ref); an `authBinding` outside
 * {@link TOOL_AUTH_BINDINGS}; a per-principal binding on a ref that is not a
 * vault key (the runtime resolves a per_user / per_agent / per_entity tool to
 * a vault key, so a `nango://` or `mcp://` tool bound that way fails at its
 * first call); `scopes` that are not a list of words.
 */
export function capabilityAuthProblems(
  def: CapabilityAuthSource
): CapabilityAuthProblem[] {
  const out: CapabilityAuthProblem[] = [];
  const vaultRefs = (def.vault ?? [])
    .map((v) => v?.ref)
    .filter((r): r is string => typeof r === "string" && r !== "");

  (def.tools ?? []).forEach((t, i) => {
    if (!t) return;
    const owner = `Tool "${typeof t.name === "string" ? t.name : `#${i}`}"`;
    const ref = t.credentialRef;
    if (typeof ref === "string") {
      const problem = refProblem(ref, owner, vaultRefs);
      if (problem)
        out.push({ path: `tools[${i}].credentialRef`, message: problem });
    }
    if (t.authBinding !== undefined) {
      const binding = toolAuthBindingSchema.safeParse(t.authBinding);
      if (!binding.success) {
        out.push({
          path: `tools[${i}].authBinding`,
          message: `${owner}: authBinding ${JSON.stringify(t.authBinding)} is not one of ${TOOL_AUTH_BINDINGS.map((b) => `"${b}"`).join(", ")}. Remove it to use "static" (the tool's own credentialRef).`,
        });
      } else if (binding.data !== "static" && typeof ref === "string") {
        const scheme = parseCredentialRef(ref)?.scheme;
        if (scheme === "nango" || scheme === "mcp")
          out.push({
            path: `tools[${i}].authBinding`,
            message: `${owner}: authBinding "${binding.data}" resolves a vault key per ${binding.data.slice(4)} at run time, but credentialRef "${ref}" is not a vault key. Remove authBinding (a ${scheme}:// tool already uses ${scheme === "nango" ? "the acting person's own connection" : "its MCP server"}), or point credentialRef at a vault[] entry.`,
          });
      }
    }
    if (t.scopes !== undefined && !toolScopesSchema.safeParse(t.scopes).success)
      out.push({
        path: `tools[${i}].scopes`,
        message: `${owner}: scopes must be a list of non-empty strings (the permissions the login asks for, e.g. ["repo", "read:user"]).`,
      });
  });

  (def.mcpServers ?? []).forEach((s, i) => {
    const ref = s?.auth?.credentialRef;
    if (typeof ref !== "string") return;
    const owner = `MCP server "${typeof s?.slug === "string" ? s.slug : `#${i}`}"`;
    const problem = refProblem(ref, owner, vaultRefs, ["vault"]);
    if (problem)
      out.push({
        path: `mcpServers[${i}].auth.credentialRef`,
        message: problem,
      });
  });

  return out;
}

/** What a capability needs connected before it can run. */
export interface CapabilityAuth {
  /** A person must supply something (a key, or an OAuth connection). */
  required: boolean;
  /**
   * provider: an OAuth connection (`nango://<provider>`); vault: a key in the
   * vault (an existing `vault://<id>`, a `vault[]` entry, or a ref that is not
   * a known scheme); mcp: an MCP server the capability registers itself (no
   * key of the person's); none: nothing.
   */
  kind: "provider" | "vault" | "mcp" | "none";
  /** kind provider: the Nango provider key. */
  provider?: string;
  /** kind vault: the id of an existing `vault://<id>` secret. */
  secretId?: string;
  /** The binding of the tool that decided `kind` (default static). */
  binding: ToolAuthBinding;
  /** The scopes that tool declares (display only). */
  scopes: string[];
}

/**
 * THE derivation of what a capability needs connected, from its tools'
 * credential refs and its `vault[]`. Precedence: an OAuth provider (the step
 * a form cannot fill) > an existing vault key > a key to be stored > an MCP
 * server > nothing. The pod's install card layers live state on top
 * (`deriveConnection`); the control plane's card hint reads the same answer.
 */
export function deriveCapabilityAuth(
  def: CapabilityAuthSource
): CapabilityAuth {
  const tools = (def.tools ?? []).filter(
    (t): t is NonNullable<typeof t> =>
      !!t && typeof t.credentialRef === "string" && t.credentialRef !== ""
  );
  const of = (t: (typeof tools)[number] | undefined) => {
    const binding = toolAuthBindingSchema.safeParse(t?.authBinding);
    const scopes = toolScopesSchema.safeParse(t?.scopes);
    return {
      binding: binding.success ? binding.data : ("static" as const),
      scopes: scopes.success ? scopes.data : [],
    };
  };
  // A ref the runtime calls: a known scheme with something after `://`.
  const callable = (t: (typeof tools)[number]) => {
    const p = parseCredentialRef(t.credentialRef as string);
    return p && isCredentialRefScheme(p.scheme) && p.target.trim() !== ""
      ? { scheme: p.scheme, target: p.target }
      : null;
  };

  for (const t of tools) {
    const p = callable(t);
    if (p?.scheme === "nango")
      return { required: true, kind: "provider", provider: p.target, ...of(t) };
  }
  for (const t of tools) {
    const p = callable(t);
    if (p?.scheme === "vault")
      return { required: true, kind: "vault", secretId: p.target, ...of(t) };
  }
  // A template-local `vault[]` ref (or any ref the runtime cannot call, which
  // the install refuses) — a key that is not stored yet.
  const local = tools.find((t) => !callable(t));
  if (local || (def.vault?.length ?? 0) > 0)
    return { required: true, kind: "vault", ...of(local) };
  const mcp = tools.find((t) => callable(t)?.scheme === "mcp");
  if (mcp) return { required: false, kind: "mcp", ...of(mcp) };
  return { required: false, kind: "none", ...of(undefined) };
}
