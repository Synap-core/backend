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
 * SEVERAL WAYS TO CONNECT (design 26e884d9, founder-approved 8 Dec 2026): a
 * tool may instead declare `methods[]`, each one way to connect it (Synap's
 * App through the broker, your own App key, a personal token), carrying its
 * own `credentialRef` / `authBinding` / `scopes` plus who it acts as
 * (`acts`: the bot or the person) and what it adds (`gives`, e.g. events);
 * `preference` orders them. A verb (`skills[]`) may declare `methods`: the
 * method keys that can serve it (absent = every method of its tool). A tool
 * with a plain `credentialRef` is the same model with ONE implicit method
 * ({@link IMPLICIT_AUTH_METHOD_KEY}), so every manifest written before stays
 * valid unchanged ({@link toolAuthMethods}).
 *
 * Pure (zod only): no database, no Node API.
 */

import { z } from "zod";

/** The ref schemes the pod's runtime can call. One entry per runtime handler. */
export const CREDENTIAL_REF_SCHEMES = [
  "nango",
  "vault",
  "mcp",
  "code-host",
] as const;
export type CredentialRefScheme = (typeof CREDENTIAL_REF_SCHEMES)[number];

const SCHEME_HELP: Record<CredentialRefScheme, string> = {
  nango: "nango://<provider> (an OAuth connection through the pod's Nango)",
  vault: "vault://<secret id> (a key already in the pod's vault)",
  mcp: "mcp://<server slug> (an MCP server this capability registers)",
  "code-host":
    "code-host://github (the person's GitHub connection, verified by the Control Plane)",
};

/**
 * Whose credential a tool runs with (the `tools.auth_binding` column).
 *   static     the tool's own `credentialRef`. DEFAULT.
 *   fixed      the tool's own vault key, ALWAYS: the account must act as the
 *              company, so nobody's own key ever takes its place (founder,
 *              31 Dec 2026).
 *   per_user   the acting person's own vault key for this capability.
 *   per_agent  the acting agent's own vault key.
 *   per_entity the run's subject entity's vault key (e.g. one per client).
 */
export const TOOL_AUTH_BINDINGS = [
  "static",
  "fixed",
  "per_user",
  "per_agent",
  "per_entity",
] as const;
export type ToolAuthBinding = (typeof TOOL_AUTH_BINDINGS)[number];
export const toolAuthBindingSchema = z.enum(TOOL_AUTH_BINDINGS);

/**
 * Does the tool run with its OWN `credentialRef` (as opposed to a key looked
 * up per person, agent or entity)? The one test for it, so a reader never
 * compares with "static" alone. An absent binding is the default; a value this
 * code does not know is not (the dispatcher refuses it by name).
 */
export function usesToolCredential(
  binding: string | null | undefined
): boolean {
  return binding == null || binding === "static" || binding === "fixed";
}

/** What the login will be allowed to do, as the provider names it. Display only. */
export const toolScopesSchema = z.array(z.string().min(1));

/** Who a connect method acts as: the capability's bot (an App) or the person who connected it. */
export const TOOL_AUTH_METHOD_ACTS = ["bot", "person"] as const;
export type ToolAuthMethodActs = (typeof TOOL_AUTH_METHOD_ACTS)[number];

/** The key of the ONE implicit method of a tool that declares no `methods[]`. */
export const IMPLICIT_AUTH_METHOD_KEY = "default";

/** A method key: what a verb's `methods` and the tool's `preference` name. */
export const AUTH_METHOD_KEY_RE = /^[a-z][a-z0-9_]{0,63}$/;

/** The tool-level keys a method carries instead, once a tool declares `methods[]`. */
const PER_METHOD_TOOL_KEYS = [
  "credentialRef",
  "authBinding",
  "scopes",
] as const;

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

/** One way to connect a tool, as authored in `tools[].methods[]`. Loose: raw manifests. */
export interface ToolAuthMethodSource {
  key?: unknown;
  /** What the connect card calls it ("Synap's GitHub App"). */
  label?: unknown;
  credentialRef?: unknown;
  authBinding?: unknown;
  scopes?: unknown;
  /** {@link TOOL_AUTH_METHOD_ACTS}. */
  acts?: unknown;
  /** What this method adds beyond the verbs (e.g. `["events"]`). */
  gives?: unknown;
  /** Only a pod admin connects it (one key for the whole pod). */
  podWide?: unknown;
  /**
   * The method's own tool config (e.g. `{ providerConfigKey }` for Synap's
   * App, `{ baseUrl, auth }` for a token), laid over the tool's `config` on
   * the method's row at install.
   */
  config?: unknown;
}

/** A tool as this rule reads it. */
export interface CapabilityAuthToolSource {
  name?: unknown;
  credentialRef?: unknown;
  authBinding?: unknown;
  scopes?: unknown;
  methods?: unknown;
  /** Method keys, most preferred first (absent: declaration order). */
  preference?: unknown;
}

/** A verb as this rule reads it: which tool serves it and which methods may. */
export interface CapabilityAuthVerbSource {
  name?: unknown;
  providerSpec?: unknown;
  requires?: unknown;
  methods?: unknown;
}

/** The part of a capability definition this rule reads. Loose on purpose: it runs on raw manifests. */
export interface CapabilityAuthSource {
  vault?: ReadonlyArray<{ ref?: unknown } | null | undefined> | null;
  tools?: ReadonlyArray<CapabilityAuthToolSource | null | undefined> | null;
  skills?: ReadonlyArray<CapabilityAuthVerbSource | null | undefined> | null;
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
 * The credential fields one carrier declares (a plain tool, or one method of
 * a tool): its `credentialRef`, `authBinding` and `scopes`. `noun` names the
 * carrier in the advice ("the tool's own credentialRef").
 */
function credentialProblems(
  c: { credentialRef?: unknown; authBinding?: unknown; scopes?: unknown },
  at: string,
  owner: string,
  noun: "tool" | "method",
  vaultRefs: string[],
  out: CapabilityAuthProblem[]
): void {
  const ref = c.credentialRef;
  if (typeof ref === "string") {
    const problem = refProblem(ref, owner, vaultRefs);
    if (problem) out.push({ path: `${at}.credentialRef`, message: problem });
  }
  if (c.authBinding !== undefined) {
    const binding = toolAuthBindingSchema.safeParse(c.authBinding);
    if (!binding.success) {
      out.push({
        path: `${at}.authBinding`,
        message: `${owner}: authBinding ${JSON.stringify(c.authBinding)} is not one of ${TOOL_AUTH_BINDINGS.map((b) => `"${b}"`).join(", ")}. Remove it to use "static" (the ${noun}'s own credentialRef).`,
      });
    } else if (binding.data !== "static" && typeof ref === "string") {
      const scheme = parseCredentialRef(ref)?.scheme;
      if (scheme === "nango" || scheme === "mcp" || scheme === "code-host")
        out.push({
          path: `${at}.authBinding`,
          message: `${owner}: authBinding "${binding.data}" ${binding.data === "fixed" ? "keeps every call on the tool's own vault key" : `resolves a vault key per ${binding.data.slice(4)} at run time`}, but credentialRef "${ref}" is not a vault key. Remove authBinding (a ${scheme}:// ${noun} already uses ${scheme === "mcp" ? "its MCP server" : "the acting person's own connection"}), or point credentialRef at a vault[] entry.`,
        });
    }
  }
  if (c.scopes !== undefined && !toolScopesSchema.safeParse(c.scopes).success)
    out.push({
      path: `${at}.scopes`,
      message: `${owner}: scopes must be a list of non-empty strings (the permissions the login asks for, e.g. ["repo", "read:user"]).`,
    });
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const isWordList = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === "string" && x.trim() !== "");

const quoteList = (xs: readonly string[]) => xs.map((x) => `"${x}"`).join(", ");

/**
 * The tools that serve a verb, by name: its `providerSpec.tool` (a declarative
 * verb), else the declared tools its `requires` lists (a code verb).
 */
function verbToolNames(
  v: CapabilityAuthVerbSource,
  toolNames: Set<string>
): string[] {
  const ps = isRecord(v.providerSpec) ? v.providerSpec : null;
  if (ps && typeof ps.tool === "string") return [ps.tool];
  const req = Array.isArray(v.requires) ? v.requires : [];
  return [
    ...new Set(
      req.filter((r): r is string => typeof r === "string" && toolNames.has(r))
    ),
  ];
}

/**
 * Every auth problem of one capability definition, all at once (empty = valid):
 * a `credentialRef` (of a tool, of one of its `methods[]`, or of an MCP
 * server's `auth`) that names no known scheme and no `vault[]` entry (an MCP
 * server's `auth` takes only a vault key: `vault://` or a `vault[]` ref); an
 * `authBinding` outside {@link TOOL_AUTH_BINDINGS}; a per-principal binding on
 * a ref that is not a vault key (the runtime resolves a per_user / per_agent /
 * per_entity tool to a vault key, so a `nango://` or `mcp://` tool bound that
 * way fails at its first call); `scopes` that are not a list of words.
 *
 * And for the ways to connect: a tool declaring `methods[]` beside a
 * tool-level `credentialRef` / `authBinding` / `scopes` (which one runs?); an
 * empty `methods[]`; a method without a key, a label, a credentialRef or an
 * `acts`; a method keyed `default` (reserved for the implicit one); a
 * `per_user` method that is `podWide` or acts as the `bot`; a method `config`
 * that is not an object; two methods with one key; a `preference` naming an
 * undeclared key;
 * a verb whose `methods` names a method its tool does not offer, or names
 * none, or whose tool cannot be told; a method no verb of its tool accepts.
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
    if (t.methods === undefined) {
      credentialProblems(t, `tools[${i}]`, owner, "tool", vaultRefs, out);
      if (t.preference !== undefined)
        out.push({
          path: `tools[${i}].preference`,
          message: `${owner}: preference orders the tool's methods[], and it declares none. Remove preference, or declare methods[].`,
        });
      return;
    }
    toolMethodsProblems(t, i, owner, vaultRefs, out);
  });

  verbMethodsProblems(def, out);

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

/** The `methods[]` of one tool, and its `preference`. */
function toolMethodsProblems(
  t: CapabilityAuthToolSource,
  i: number,
  owner: string,
  vaultRefs: string[],
  out: CapabilityAuthProblem[]
): void {
  for (const key of PER_METHOD_TOOL_KEYS)
    if (t[key] !== undefined)
      out.push({
        path: `tools[${i}].${key}`,
        message: `${owner}: declares methods[] and a tool-level ${key}; with methods[] each method carries its own ${key}, so it is unclear which one runs. Move it into the method it belongs to.`,
      });
  if (!Array.isArray(t.methods) || t.methods.length === 0) {
    out.push({
      path: `tools[${i}].methods`,
      message: `${owner}: methods must be a non-empty list of ways to connect (e.g. [{ "key": "token", "label": "A personal access token", "credentialRef": "githubToken", "acts": "person" }]). Remove methods to keep one credentialRef on the tool.`,
    });
    return;
  }
  const seen = new Set<string>();
  t.methods.forEach((m: unknown, j: number) => {
    const at = `tools[${i}].methods[${j}]`;
    if (!isRecord(m)) {
      out.push({
        path: at,
        message: `${owner}: methods[${j}] must be an object { key, label, credentialRef, acts }.`,
      });
      return;
    }
    const k = m as ToolAuthMethodSource;
    const key = typeof k.key === "string" ? k.key : null;
    const mOwner = `${owner} method "${key ?? `#${j}`}"`;
    if (key === null || !AUTH_METHOD_KEY_RE.test(key))
      out.push({
        path: `${at}.key`,
        message: `${mOwner}: key must be a lowercase word (letters, digits, "_"; e.g. "synap_app", "token"): verbs and preference name the method by it.`,
      });
    else if (key === IMPLICIT_AUTH_METHOD_KEY)
      out.push({
        path: `${at}.key`,
        message: `${mOwner}: the key "${IMPLICIT_AUTH_METHOD_KEY}" is reserved for the one method of a tool that declares no methods[]. Name the way to connect ("synap_app", "token").`,
      });
    else if (seen.has(key))
      out.push({
        path: `${at}.key`,
        message: `${owner}: two methods have the key "${key}". Each way to connect needs its own key.`,
      });
    if (key !== null) seen.add(key);
    if (typeof k.label !== "string" || k.label.trim() === "")
      out.push({
        path: `${at}.label`,
        message: `${mOwner}: label is required: the connect screen shows it ("Synap's GitHub App", "A personal access token").`,
      });
    if (typeof k.credentialRef !== "string")
      out.push({
        path: `${at}.credentialRef`,
        message: `${mOwner}: credentialRef is required: a method is a way to connect, so it names the credential it connects (nango://<provider>, vault://<id>, mcp://<server>, or a vault[] ref).`,
      });
    credentialProblems(k, at, mOwner, "method", vaultRefs, out);
    if (!(TOOL_AUTH_METHOD_ACTS as readonly unknown[]).includes(k.acts))
      out.push({
        path: `${at}.acts`,
        message: `${mOwner}: acts must be ${quoteList(TOOL_AUTH_METHOD_ACTS)} (who the calls act as: the capability's bot, or the person who connected it); it is ${JSON.stringify(k.acts)}.`,
      });
    if (k.gives !== undefined && !isWordList(k.gives))
      out.push({
        path: `${at}.gives`,
        message: `${mOwner}: gives must be a list of non-empty strings (what this method adds, e.g. ["events"]).`,
      });
    if (k.podWide !== undefined && typeof k.podWide !== "boolean")
      out.push({
        path: `${at}.podWide`,
        message: `${mOwner}: podWide must be true or false.`,
      });
    // "fixed" is about the whole tool: with other ways beside it, another way
    // could still be picked, so on a method it would promise what it cannot.
    if (k.authBinding === "fixed")
      out.push({
        path: `${at}.authBinding`,
        message: `${mOwner}: authBinding "fixed" is for a tool with one credential, not for one of several ways to connect. Give the tool its own credentialRef and authBinding "fixed", and remove methods.`,
      });
    // per_user = each person's OWN key: it can be neither one key for the
    // whole pod nor the capability's bot.
    if (k.authBinding === "per_user" && k.podWide === true)
      out.push({
        path: `${at}.podWide`,
        message: `${mOwner}: podWide (one key a pod admin connects for everyone) contradicts authBinding "per_user" (each person connects their own). Remove one.`,
      });
    if (k.authBinding === "per_user" && k.acts === "bot")
      out.push({
        path: `${at}.acts`,
        message: `${mOwner}: acts "bot" contradicts authBinding "per_user": a person's own key acts as that person. Use acts "person", or remove authBinding.`,
      });
    if (k.config !== undefined && !isRecord(k.config))
      out.push({
        path: `${at}.config`,
        message: `${mOwner}: config must be an object (the method's own tool config, laid over the tool's config).`,
      });
  });
  if (t.preference === undefined) return;
  if (!isWordList(t.preference)) {
    out.push({
      path: `tools[${i}].preference`,
      message: `${owner}: preference must be a list of method keys, most preferred first.`,
    });
    return;
  }
  const dup = t.preference.filter((p, n, all) => all.indexOf(p) !== n);
  const unknown = t.preference.filter((p) => !seen.has(p));
  if (unknown.length > 0 || dup.length > 0)
    out.push({
      path: `tools[${i}].preference`,
      message: `${owner}: preference ${unknown.length > 0 ? `names ${quoteList(unknown)}, which ${unknown.length === 1 ? "is not a method" : "are not methods"} of this tool` : `lists ${quoteList([...new Set(dup)])} twice`}. Its methods are ${quoteList([...seen])}.`,
    });
}

/**
 * The verbs' `methods`: each names methods its ONE tool offers (a tool with
 * no `methods[]` offers the implicit "default"); and each method of a tool
 * with `methods[]` is accepted by at least one verb of that tool.
 */
function verbMethodsProblems(
  def: CapabilityAuthSource,
  out: CapabilityAuthProblem[]
): void {
  const tools = (def.tools ?? []).filter(
    (t): t is CapabilityAuthToolSource => !!t && typeof t.name === "string"
  );
  const toolNames = new Set(tools.map((t) => t.name as string));
  const keysOf = new Map(
    tools.map((t) => [t.name as string, toolAuthMethods(t).map((m) => m.key)])
  );
  const accepted = new Map<string, Set<string>>();
  const served = new Set<string>();

  (def.skills ?? []).forEach((v, i) => {
    if (!v) return;
    const names = verbToolNames(v, toolNames);
    for (const n of names) served.add(n);
    const owner = `Verb "${typeof v.name === "string" ? v.name : `#${i}`}"`;
    if (v.methods === undefined) {
      for (const n of names) accepted.set(n, new Set(keysOf.get(n) ?? []));
      return;
    }
    const at = `skills[${i}].methods`;
    if (!isWordList(v.methods) || v.methods.length === 0) {
      out.push({
        path: at,
        message: `${owner}: methods must be a non-empty list of the method keys that can serve it. Remove methods to let every method of its tool serve it.`,
      });
      return;
    }
    const tool =
      names.length === 1 && toolNames.has(names[0]!) ? names[0]! : null;
    if (!tool) {
      out.push({
        path: at,
        message: `${owner}: names methods, but its tool cannot be told (${names.length === 0 ? "it names no tool of this capability" : `it names ${quoteList(names)}`}). Set providerSpec.tool, or require exactly one of this capability's tools.`,
      });
      return;
    }
    const offered = keysOf.get(tool) ?? [];
    const unknown = v.methods.filter((m) => !offered.includes(m));
    if (unknown.length > 0)
      out.push({
        path: at,
        message: `${owner}: names ${quoteList(unknown)}, which tool "${tool}" does not offer. ${
          tools.find((t) => t.name === tool)?.methods === undefined
            ? `Tool "${tool}" declares no methods[], so its one method is "${IMPLICIT_AUTH_METHOD_KEY}".`
            : `Its methods are ${quoteList(offered)}.`
        }`,
      });
    const acc = accepted.get(tool) ?? new Set<string>();
    for (const m of v.methods) acc.add(m);
    accepted.set(tool, acc);
  });

  (def.tools ?? []).forEach((t, i) => {
    if (!t || typeof t.name !== "string" || !Array.isArray(t.methods)) return;
    if (!served.has(t.name)) return;
    const acc = accepted.get(t.name) ?? new Set<string>();
    t.methods.forEach((m: unknown, j: number) => {
      const key = isRecord(m) && typeof m.key === "string" ? m.key : null;
      if (key === null || acc.has(key)) return;
      out.push({
        path: `tools[${i}].methods[${j}]`,
        message: `Tool "${t.name}" method "${key}": no verb of this tool accepts it, so connecting it unlocks nothing. Add "${key}" to a verb's methods, or remove the method.`,
      });
    });
  });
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
  /**
   * kind provider, via `code-host://`: the connection is the person's GitHub,
   * verified by the Control Plane, not a broker account (the broker never
   * lists it, so its state and setup do not come from the broker).
   */
  codeHost?: true;
  /** kind vault: the id of an existing `vault://<id>` secret. */
  secretId?: string;
  /** The binding of the tool (or preferred method) that decided `kind` (default static). */
  binding: ToolAuthBinding;
  /** The scopes that tool declares (display only). */
  scopes: string[];
  /**
   * Present only when a tool declares `methods[]`: every way to connect, the
   * preferred first per tool. The fields above are then the preferred
   * method's, so a reader that knows no methods keeps working.
   */
  methods?: CapabilityAuthMethod[];
}

/** One way to connect, as the connect screen and the dispatcher read it. */
export interface CapabilityAuthMethod extends Omit<CapabilityAuth, "methods"> {
  /** The method key ({@link IMPLICIT_AUTH_METHOD_KEY} for a plain tool). */
  key: string;
  label: string | null;
  /** The tool it connects. */
  tool: string | null;
  acts: ToolAuthMethodActs | null;
  gives: string[];
  podWide: boolean;
  /** The verbs it can serve (it unlocks them once connected). */
  verbs: string[];
}

/** A tool's way to connect, normalised: what install and dispatch read. */
export interface ToolAuthMethod {
  key: string;
  /** true for the ONE method of a tool that declares no `methods[]`. */
  implicit: boolean;
  label: string | null;
  credentialRef: string | null;
  binding: ToolAuthBinding;
  scopes: string[];
  acts: ToolAuthMethodActs | null;
  gives: string[];
  podWide: boolean;
  /** The method's own config (laid over the tool's); null for the implicit method. */
  config: Record<string, unknown> | null;
}

/**
 * A tool's ways to connect, most preferred first: its `methods[]` ordered by
 * `preference` (keys it does not list follow in declaration order), or, for a
 * tool with no `methods[]`, ONE implicit method built from the tool's own
 * `credentialRef` / `authBinding` / `scopes`. Loose: entries that break the
 * rule are skipped (the rule names them; {@link capabilityAuthProblems}).
 */
export function toolAuthMethods(t: CapabilityAuthToolSource): ToolAuthMethod[] {
  const norm = (
    c: ToolAuthMethodSource,
    key: string,
    implicit: boolean
  ): ToolAuthMethod => {
    const binding = toolAuthBindingSchema.safeParse(c.authBinding);
    const scopes = toolScopesSchema.safeParse(c.scopes);
    return {
      key,
      implicit,
      label:
        typeof c.label === "string" && c.label.trim() !== "" ? c.label : null,
      credentialRef:
        typeof c.credentialRef === "string" && c.credentialRef !== ""
          ? c.credentialRef
          : null,
      binding: binding.success ? binding.data : "static",
      scopes: scopes.success ? scopes.data : [],
      acts: (TOOL_AUTH_METHOD_ACTS as readonly unknown[]).includes(c.acts)
        ? (c.acts as ToolAuthMethodActs)
        : null,
      gives: isWordList(c.gives) ? c.gives : [],
      podWide: c.podWide === true,
      config: !implicit && isRecord(c.config) ? c.config : null,
    };
  };
  if (t.methods === undefined) return [norm(t, IMPLICIT_AUTH_METHOD_KEY, true)];
  if (!Array.isArray(t.methods)) return [];
  const declared: ToolAuthMethod[] = [];
  for (const m of t.methods) {
    if (!isRecord(m) || typeof m.key !== "string") continue;
    if (declared.some((d) => d.key === m.key)) continue;
    declared.push(norm(m as ToolAuthMethodSource, m.key, false));
  }
  const pref = isWordList(t.preference) ? t.preference : [];
  const rank = (k: string) => {
    const n = pref.indexOf(k);
    return n === -1 ? pref.length : n;
  };
  return declared
    .map((m, n) => ({ m, n }))
    .sort((a, b) => rank(a.m.key) - rank(b.m.key) || a.n - b.n)
    .map(({ m }) => m);
}

/** A credential carrier: a plain tool, or one method of a tool. */
type Carrier = {
  credentialRef: string;
  authBinding?: unknown;
  scopes?: unknown;
};

/** The precedence rule over carriers (see {@link deriveCapabilityAuth}). */
function deriveFromCarriers(
  carriers: Carrier[],
  vaultDeclared: boolean
): Omit<CapabilityAuth, "methods"> {
  const of = (t: Carrier | undefined) => {
    const binding = toolAuthBindingSchema.safeParse(t?.authBinding);
    const scopes = toolScopesSchema.safeParse(t?.scopes);
    return {
      binding: binding.success ? binding.data : ("static" as const),
      scopes: scopes.success ? scopes.data : [],
    };
  };
  // A ref the runtime calls: a known scheme with something after `://`.
  const callable = (t: Carrier) => {
    const p = parseCredentialRef(t.credentialRef);
    return p && isCredentialRefScheme(p.scheme) && p.target.trim() !== ""
      ? { scheme: p.scheme, target: p.target }
      : null;
  };

  for (const t of carriers) {
    const p = callable(t);
    if (p?.scheme === "nango")
      return { required: true, kind: "provider", provider: p.target, ...of(t) };
  }
  // `code-host://github`: the person's GitHub, verified by the Control Plane.
  // It needs a connection like a provider (the person signs in to GitHub), so
  // it is a "provider" need; its live state comes from the code-host read, not
  // the broker (`loadProviderConnections`).
  for (const t of carriers) {
    const p = callable(t);
    if (p?.scheme === "code-host")
      return {
        required: true,
        kind: "provider",
        provider: p.target,
        codeHost: true,
        ...of(t),
      };
  }
  for (const t of carriers) {
    const p = callable(t);
    if (p?.scheme === "vault")
      return { required: true, kind: "vault", secretId: p.target, ...of(t) };
  }
  // A template-local `vault[]` ref (or any ref the runtime cannot call, which
  // the install refuses) — a key that is not stored yet.
  const local = carriers.find((t) => !callable(t));
  if (local || vaultDeclared)
    return { required: true, kind: "vault", ...of(local) };
  const mcp = carriers.find((t) => callable(t)?.scheme === "mcp");
  if (mcp) return { required: false, kind: "mcp", ...of(mcp) };
  return { required: false, kind: "none", ...of(undefined) };
}

/**
 * THE derivation of what a capability needs connected, from its tools'
 * credential refs and its `vault[]`. Precedence: an OAuth provider (the step
 * a form cannot fill) > an existing vault key > a key to be stored > an MCP
 * server > nothing. A tool with `methods[]` takes part through its PREFERRED
 * method only, and the answer then lists every method (`methods`). The pod's
 * install card layers live state on top (`deriveConnection`); the control
 * plane's card hint reads the same answer.
 */
export function deriveCapabilityAuth(
  def: CapabilityAuthSource
): CapabilityAuth {
  const tools = (def.tools ?? []).filter(
    (t): t is CapabilityAuthToolSource => !!t
  );
  const withMethods = tools.filter((t) => t.methods !== undefined);
  const carriers: Carrier[] = tools.flatMap((t): Carrier[] => {
    const m = t.methods === undefined ? null : toolAuthMethods(t)[0];
    const c = m
      ? {
          credentialRef: m.credentialRef,
          authBinding: m.binding,
          scopes: m.scopes,
        }
      : {
          credentialRef: t.credentialRef,
          authBinding: t.authBinding,
          scopes: t.scopes,
        };
    return typeof c.credentialRef === "string" && c.credentialRef !== ""
      ? [c as Carrier]
      : [];
  });
  const auth = deriveFromCarriers(carriers, (def.vault?.length ?? 0) > 0);
  if (withMethods.length === 0) return auth;

  const toolNames = new Set(
    tools.map((t) => t.name).filter((n): n is string => typeof n === "string")
  );
  const verbs = (def.skills ?? []).filter(
    (v): v is CapabilityAuthVerbSource => !!v && typeof v.name === "string"
  );
  const methods: CapabilityAuthMethod[] = withMethods.flatMap((t) => {
    const tool = typeof t.name === "string" ? t.name : null;
    return toolAuthMethods(t).map((m) => ({
      ...deriveFromCarriers(
        m.credentialRef
          ? [
              {
                credentialRef: m.credentialRef,
                authBinding: m.binding,
                scopes: m.scopes,
              },
            ]
          : [],
        false
      ),
      key: m.key,
      label: m.label,
      tool,
      acts: m.acts,
      gives: m.gives,
      podWide: m.podWide,
      verbs: tool
        ? verbs
            .filter(
              (v) =>
                verbToolNames(v, toolNames).includes(tool) &&
                (!isWordList(v.methods) || v.methods.includes(m.key))
            )
            .map((v) => v.name as string)
        : [],
    }));
  });
  return { ...auth, methods };
}
