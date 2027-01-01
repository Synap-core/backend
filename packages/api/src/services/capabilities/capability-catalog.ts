/**
 * Capability CATALOG read-model — the pack-grouped, status-computed view that is
 * the keystone of the capability UX consolidation (see CAPABILITIES-NORTH-STAR (team pod)).
 *
 * Where `listCapabilities` (capability-registry.ts) returns a FLAT list — every
 * tool and every skill as its own (duplicated) entry — this builder returns ONE
 * `CapabilityCard` per PACK:
 *   - one card per installed capability CONTAINER (`capabilities` table), with its
 *     member tools (→ connection) and member skills (→ verbs) folded in, plus
 *   - one card per AVAILABLE template (from the Control Plane catalog — the
 *     single source of truth) that has NO matching installed container.
 *
 * The single computed `status` per card drives every surface (CLI / browser /
 * Raycast): each card carries exactly one `nextAction`. De-dup is by pack
 * identity (a container's NAME, which the applier sets to the template's name) —
 * fixing today's read-model that surfaces duplicate bare tools/skills.
 *
 * Read-only. No writes, no governance (reads are auto-approved). Resilient: a
 * connector-resolver failure degrades a connection to `state:"missing"`, never a
 * 500 — the catalog always renders.
 */

import { rowsWithWaitingKey, sendsTo } from "./shared-key-waits.js";
import { db, eq, and, or, isNull, isNotNull, inArray } from "@synap/database";
import {
  capabilities,
  tools,
  skills,
  links,
  secrets,
} from "@synap/database/schema";
import type {
  CapabilityDefinition,
  CapabilityParamObtain,
} from "@synap/playbooks";
import { readParamObtain } from "./param-obtain.js";

import { userVisibleWhere } from "../../utils/user-visible-where.js";
import {
  capabilityNextAction,
  type CapabilityNextAction,
} from "./capability-enable-link.js";
import { resolveBroker } from "../../connectors/index.js";
import {
  isCodeHostNotConfigured,
  readCodeHostConnections,
} from "../github/code-host.js";
import {
  declaredProviders,
  isProviderUnavailable,
} from "./provider-availability.js";
import {
  fetchCPCapabilityTemplates,
  fetchCPCapabilityTemplateByKey,
} from "./cp-template-client.js";
import { READ_ONLY_BUILTIN_VERBS } from "./builtin-verbs.js";
import {
  deriveCapabilityAuth,
  parseCredentialRef,
  toolAuthMethods,
  type CapabilityAuthToolSource,
} from "@synap-core/types/capability-manifest";
import { approvalRefusesRun } from "@synap/capability-gate";

// ── Contract (matched verbatim by the CLI being built in parallel) ────────────

export type CapabilityCardStatus =
  | "available"
  | "needs_connection"
  | "connected"
  | "draft"
  | "ready"
  | "partial"
  | "unavailable";

export interface CapabilityCardConnection {
  required: boolean;
  /** nango:// => "provider", vault:// => "vault". null when none/unknown. */
  kind: "provider" | "vault" | null;
  /** providerConfigKey, e.g. "google" — present for provider connections. */
  provider?: string;
  /**
   * `missing` = connectable, the user just hasn't. `unavailable` = this POD
   * cannot offer it at all (Nango answered and doesn't declare the provider), so
   * "Connect" would dead-end — only claimed when availability is actually KNOWN.
   */
  state: "connected" | "missing" | "expired" | "unavailable";
  /**
   * Present when the connection could NOT be checked — the broker faulted or its
   * list failed — so `state` is only the connectable default, not a verdict.
   * Surfaces must render "couldn't check" with a retry, never "not connected".
   */
  unverified?: { reason: string; message: string };
  /** connectionId (or display account) when connected. */
  account?: string;
  /**
   * True for a pod-internal credential (a `vault://<id>` secret the operator
   * holds) rather than a third-party OAuth (nango://) connection. Lets surfaces
   * distinguish "internal key" from "external account" without re-parsing refs.
   */
  internal?: boolean;
}

/** A single declared parameter of a verb (richer than `params: string[]`). */
export interface CapabilityCardVerbParam {
  name: string;
  type?: string;
  required?: boolean;
  description?: string;
}

export interface CapabilityCardVerb {
  /** Backing skill NAME — the verbId the execute door resolves. */
  verbId: string;
  /** Backing skill UUID (installed verbs only; null for an available template). */
  skillId: string | null;
  label: string;
  /** One-line description from the backing skill (`skill.description`). */
  description?: string | null;
  /**
   * read / write / action — derived (read-ish name → read; mutating-action name
   * → action; else write), honoring an explicit `metadata.verbType` override.
   * `action` is additive: a mutating verb that is an action (reply/send/…) rather
   * than a create/update. TODO: promote fully to explicit skill metadata.
   */
  type: "read" | "write" | "action";
  /** The backing skill passes the run gate's `approvalRefusesRun`. */
  enabled: boolean;
  /**
   * Run posture for an agent (`catalogVerbPosture`): `auto` runs now, `propose`
   * files a review. Under a lens it honours the grant, exactly as
   * `GET /capabilities/actions` does. Not the approval gate — that is `enabled`.
   */
  governance: "auto" | "propose";
  /** enabled AND (no connection required OR connection connected). */
  runnable: boolean;
  /** Parameter names the verb accepts — for `cap run <verb> --<param> …` hints. */
  params: string[];
  /**
   * Typed parameter schema (name + type + required + description) derived from the
   * skill's `parameters` JSON-schema — for the run form + inspector, which need
   * types, not just names. Empty when the skill declares no parameters.
   */
  paramsSchema: CapabilityCardVerbParam[];
  /**
   * Free-form functional tag from the backing skill (`skills.category`, e.g.
   * "enrichment") — lets a surface find "the enrichment verbs for this entity"
   * by CONFIGURATION instead of hardcoding verb ids. Absent when the skill (or
   * its template definition) declares no category.
   */
  category?: string;
  /**
   * ROUTING intent (`ABSTRACT_VERBS`) — what this verb MEANS independent of its
   * vendor, so a surface can ask "what can send a message?" without knowing
   * `gmail_send`. Read off the OWNING TOOL's `capabilities[]` verb-catalog entry
   * (installed cards) or the template's own skill def (available cards) — the
   * two places the applier writes it. `skills` has no `intent` column, so a card
   * verb can only carry it by that join.
   *
   * ABSENT, never guessed: a legacy verb that declares no intent must stay out
   * of every intent bucket (same rule as `foldVerbsByIntent`). The value is a
   * registry slug, not a closed union.
   */
  intent?: string;
}

/** Extract parameter NAMES from a skill `parameters` blob (JSON-schema or flat). */
function extractParamNames(schema: unknown): string[] {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) return [];
  const obj = schema as Record<string, unknown>;
  if (
    obj.properties &&
    typeof obj.properties === "object" &&
    !Array.isArray(obj.properties)
  ) {
    return Object.keys(obj.properties as Record<string, unknown>);
  }
  return Object.keys(obj);
}

/**
 * The FLAT convention's closed value vocabulary — `"<jsonType>"` for a required
 * param, `"<jsonType>?"` for an optional one. Every seeded skill that declares
 * flat `parameters` draws from exactly these eight tokens; the map is the SSOT
 * for that fact. A token OUTSIDE this set is not an error (see below) — the set
 * only decides which values carry a trustworthy `type`.
 */
const FLAT_PARAM_TYPES: ReadonlySet<string> = new Set([
  "string",
  "number",
  "boolean",
  "array",
  "object",
  // `integer` is not in the seeded corpus today, but it is the one JSON-schema
  // primitive a template author would reach for next; accepting it costs
  // nothing and keeps the first such template from degrading silently.
  "integer",
]);

/**
 * Parse ONE flat-convention value (`"string"`, `"number?"`, …) into the typed
 * fields it carries.
 *
 * The flat convention encodes BOTH type and optionality — the `?` suffix means
 * optional, its absence means required. This was previously discarded wholesale
 * (`Object.keys(obj).map(name => ({ name }))`), which is why every seeded param
 * rendered as an identical, required-looking text box.
 *
 * DEGRADATION IS DELIBERATE AND TOTAL: an unrecognized value (a nested object, a
 * number, a token outside `FLAT_PARAM_TYPES`, an author's freehand
 * `"the user's email"`) yields `{}` — the param keeps its NAME and renders as an
 * untyped field. A param must never be dropped and this must never throw: a
 * form that silently omits an argument is strictly worse than one that shows it
 * untyped.
 */
function parseFlatParamValue(
  raw: unknown
): Pick<CapabilityCardVerbParam, "type" | "required"> {
  if (typeof raw !== "string") return {};
  const trimmed = raw.trim();
  const optional = trimmed.endsWith("?");
  const token = (optional ? trimmed.slice(0, -1) : trimmed).trim();
  if (!FLAT_PARAM_TYPES.has(token)) return {};
  return { type: token, required: !optional };
}

/**
 * Extract a TYPED parameter list from a skill `parameters` blob. Honors the
 * JSON-schema shape (`{ properties: { name: { type, description } }, required }`)
 * — pulling `type`/`description` per property and `required` from the schema's
 * `required[]`. Falls back to the flat `{ name: "type?" }` map, whose value
 * carries type + optionality (see `parseFlatParamValue`). Mirrors
 * `extractParamNames`' two shapes additively.
 *
 * Exported for test only — the catalog is the sole production caller.
 */
export function extractParamsSchema(
  schema: unknown
): CapabilityCardVerbParam[] {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) return [];
  const obj = schema as Record<string, unknown>;
  const props = obj.properties;
  if (props && typeof props === "object" && !Array.isArray(props)) {
    const requiredList = Array.isArray(obj.required)
      ? (obj.required as unknown[]).filter(
          (r): r is string => typeof r === "string"
        )
      : [];
    return Object.entries(props as Record<string, unknown>).map(
      ([name, raw]) => {
        const def =
          raw && typeof raw === "object" && !Array.isArray(raw)
            ? (raw as Record<string, unknown>)
            : {};
        return {
          name,
          ...(typeof def.type === "string" ? { type: def.type } : {}),
          required: requiredList.includes(name),
          ...(typeof def.description === "string"
            ? { description: def.description }
            : {}),
        };
      }
    );
  }
  // Flat shape — the value carries type + optionality; an unparseable value
  // degrades to a named-but-untyped param rather than being dropped.
  return Object.entries(obj).map(([name, raw]) => ({
    name,
    ...parseFlatParamValue(raw),
  }));
}

/** A template's INSTALL parameter — what the caller supplies to `apply` it. */
export interface CapabilityCardInstallParam {
  name: string;
  label?: string;
  type?: string;
  required?: boolean;
  description?: string;
  secret?: boolean;
  /** How a person gets this value (manifest `obtain`, `param-obtain.ts`). */
  obtain?: CapabilityParamObtain;
}

export interface CapabilityCard {
  /** Container id; null for an available-only template. */
  id: string | null;
  /** Stable identity: template key if known, else container id/slug. */
  key: string;
  /** Pack display name, e.g. "Nango — Google Workspace". */
  name: string;
  description?: string | null;
  source: "installed" | "available";
  status: CapabilityCardStatus;
  connection?: CapabilityCardConnection;
  verbs: CapabilityCardVerb[];
  /**
   * The pack's composition — the names of its member tools + skills and the
   * backing credential ref/kind (provider/vault). Lets the hero UI render "what's
   * inside" without re-deriving from verbs/connection. Derived from the same
   * container members (or template def) the card folds in.
   */
  anatomy: {
    tools: string[];
    skills: string[];
    credential?: string;
  };
  /**
   * Its member TOOL rows the run gate refuses (`approvalRefusesRun` on
   * `tools.approved`, the same predicate `gateCapabilityExecution` denies on),
   * so every action that calls through one is refused "installed but not
   * enabled" however many of its verbs are on. Present only when one is off.
   *
   * Founder dogfood 2026-10-30: Hetzner Cloud read "6 of 6 on" while its
   * `hetzner_cloud` row had never been approved (the CLI's one-shot approve
   * timed out), and the run failed with nothing on any screen to turn on.
   * Turned on by `tools.setApproved` / `POST /tools/:id/approve`, a person's
   * step (an agent is refused).
   *
   * `sharedKey`: the row is on, but it uses a shared key and nobody who may
   * has set where it goes (`shared-key-target.ts`): only a pod admin turns it
   * on. `hosts`: where it sends its key, read before turning it on; `digest`:
   * the same, sent back with the switch, so what is turned on is what was read.
   */
  toolsOff?: Array<{
    id: string;
    name: string;
    sharedKey?: true;
    hosts?: string[];
    digest: string;
  }>;
  /**
   * The template's INSTALL params — what the caller must supply to apply it (e.g.
   * a vault credential, a baseUrl). Surfaced so the CLI can prompt for them and
   * apply WITH params (which wires the credential into the tool), instead of a
   * disconnected post-hoc vault write. Empty when the template declares none.
   */
  installParams: CapabilityCardInstallParam[];
  /**
   * True for the pod-wide "Synap Core" pack — Synap's own first-party verbs,
   * not a connector. Additive and optional (absent on every other card, and on
   * older pods): agent-facing listings summarise such a pack as ONE line and
   * expand it only when asked for by `key`.
   */
  builtIn?: true;
  /**
   * The ONE thing to do next, and WHERE. `url` is a deep link to this card
   * (absent for an available-only template, which has no installed container);
   * `opensIn` says which client can follow it — see `CapabilityNextAction`.
   */
  nextAction: CapabilityNextAction;
}

/** Map a template definition's declared params → the card's install-param specs. */
/**
 * "Does this param NAME look like a credential?" — the ONE heuristic.
 *
 * It was inline in {@link extractInstallParams}. It is now also the FALLBACK
 * redactor in `services/proposals/proposal-setup.ts`: when a manifest cannot be
 * derived (unsynced slug, catalog throw, a slug an agent invented on
 * `market.install`), that door has no `secret` flags to redact by and used to
 * pass `data.params` through RAW. A second copy of this regex would be a fork
 * on a security boundary, so it lives here and is imported there.
 */
export function isSecretParamName(name: string): boolean {
  return /key|token|secret|password/i.test(name);
}

export function extractInstallParams(
  def: CapabilityDefinition
): CapabilityCardInstallParam[] {
  const params = (def as { params?: Array<Record<string, unknown>> }).params;
  if (!Array.isArray(params)) return [];
  return params.map((p) => {
    const type = typeof p.type === "string" ? p.type : undefined;
    // Dropped when invalid: a cached manifest was not validated here.
    const obtain = readParamObtain(p.obtain);
    return {
      name: String(p.name),
      ...(typeof p.label === "string" ? { label: p.label } : {}),
      ...(type ? { type } : {}),
      ...(typeof p.required === "boolean" ? { required: p.required } : {}),
      ...(typeof p.description === "string"
        ? { description: p.description }
        : {}),
      ...(obtain ? { obtain } : {}),
      // Prompt these masked: an explicit secret/password type, or the
      // conventional credential param names used by vault-generic templates.
      ...(type === "password" ||
      type === "secret" ||
      isSecretParamName(String(p.name))
        ? { secret: true }
        : {}),
    };
  });
}

export interface CapabilityCatalogContext {
  /** Absent/null = POD-WIDE view (pod-global capabilities only, no workspace
   *  overlay) — capabilities are viewable without an active workspace lens. */
  workspaceId?: string | null;
  userId: string;
  /** Resolve this key/name even if excluded from the default-sync list
   *  (syncByDefault=false) — see `loadTemplates`'s doc. */
  extraKey?: string;
  /** Return only the card whose `key` (or container `id`) matches,
   *  case-insensitive — e.g. to expand the Synap Core verbs. */
  key?: string;
}

// ── Verb type heuristic ───────────────────────────────────────────────────────
//
// read if ANY token of the verb (backing skill) name is a read-ish word, else
// write. Matches the read word as a whole `_`/`.`-delimited token ANYWHERE — verb
// names put the action LAST (gmail_search, calendar_list, drive_search), and
// Synap Core builtins are dotted (entity.query, feed.read) — so a start-anchored
// test, or one that only recognizes `_` as a boundary, would wrongly classify
// those as writes.
// TODO: this should become EXPLICIT skill metadata (a `read`/`write` field on the
// skill row) rather than a name heuristic — the heuristic is the bootstrap.
const READ_TOKEN =
  /(^|[_.])(list|search|get|read|find|fetch|show|query|view|count)([_.]|$)/i;
// An `action` is a mutating verb that is a DISPATCH (reply/send/run/…) rather than
// a create/update — a third class layered onto the read/write split. Same token
// style as READ_TOKEN (whole `_`/`.`-delimited token anywhere).
const ACTION_TOKEN =
  /(^|[_.])(reply|invite|send|post|run|trigger|cancel|dispatch)([_.]|$)/i;

type VerbType = "read" | "write" | "action";

/**
 * Classify a verb. An explicit `metadata.verbType` ("read"|"write"|"action") wins.
 * Next, for a BUILTIN verb, defer to `READ_ONLY_BUILTIN_VERBS` — the same set the
 * execute gate (`execute-capability.ts`) auto-runs — so the catalog label can never
 * disagree with what actually runs unattended; this also correctly covers dotted
 * builtin ids (`entity.query`, `feed.read`, `market.search`, …) that the name
 * heuristic below would otherwise misclassify. Otherwise, read-ish names → read,
 * action/dispatch names → action, else write. read is checked before action to
 * keep existing read classification stable.
 */
export function verbType(
  verbId: string,
  metadata?: Record<string, unknown> | null,
  kind?: string | null
): VerbType {
  const override = metadata?.verbType;
  if (override === "read" || override === "write" || override === "action") {
    return override;
  }
  if (kind === "builtin" && READ_ONLY_BUILTIN_VERBS.has(verbId)) return "read";
  if (READ_TOKEN.test(verbId)) return "read";
  if (ACTION_TOKEN.test(verbId)) return "action";
  return "write";
}

// ── Credential-ref → connection requirement ───────────────────────────────────

export interface ConnState {
  /** Provider keys connected for the user → their connectionId. */
  providerConn: Map<string, string>;
  /**
   * Provider keys this pod's Nango DECLARES (uniqueKey and provider, lowercased).
   * `null` means UNKNOWN — the lookup failed, so availability is unproven and no
   * caller may claim a provider is unavailable.
   */
  providerAvailable: Set<string> | null;
  /**
   * Why `providerConn` could not be read (broker fault / failed list). Absent
   * when the list answered or no broker is configured — an unread list must not
   * render as "not connected".
   */
  providerConnFault?: { reason: string; message: string } | null;
  /** Real `vault://<id>` secret ids that exist (not soft-deleted). */
  vaultExists: Set<string>;
  /**
   * LABELS for the resolvable vault ids — name + category, never a value.
   *
   * Same query, same own-or-pod-wide scoping as {@link ConnState.vaultExists}:
   * an id the caller cannot resolve has no entry here either, so a label can
   * never disclose the existence of someone else's secret. Exists because a
   * review surface that can only say "Linked vault secret" asks the human to
   * consent to a credential nobody named — and an agent chooses that ref.
   */
  vaultMeta: Map<string, { name: string; service?: string }>;
  /**
   * Nango connectionIds (`secrets.account_hint`) whose connection-health mirror
   * reads `needs_reauth` (dispatch saw ≥2 auth failures). A provider that is
   * LISTED in Nango but whose connection is here reads `expired`, not `connected` —
   * this is what finally makes "connected" mean USABLE instead of merely listed.
   */
  reauthConnIds: Set<string>;
  /**
   * Whether the pod has a connection service: true when one resolved, false
   * when none is configured, null when it faulted. Optional: a state built
   * before it was read (tests, older callers) says nothing about it.
   */
  broker?: boolean | null;
}

/**
 * Derive a card's `connection` from the credential refs of its member tools (or a
 * template's tools), plus whether the source declares any vault requirement.
 *
 * A `nango://<provider>` ref => a provider connection (OAuth); state is connected
 * when the user has a live Nango connection for that provider. A `vault://<id>`
 * ref => a vault credential; state is connected when the secret row exists. A
 * template-local vault ref (e.g. "apiKeySecret", not yet materialized) or a
 * declared `vault[]` => a vault requirement that is necessarily `missing` until
 * installed. No credentialed tool => no connection required.
 *
 * Exported for unit testing (pure over its `ConnState` arg) — mirrors
 * `extractParamsSchema` above. It carries the health-derivation branch
 * (`reauthConnIds` → `expired`), the wave's core logic.
 */
export function deriveConnection(
  credentialRefs: Array<string | null | undefined>,
  hasVaultRequirement: boolean,
  conn: ConnState
): CapabilityCardConnection {
  // WHAT it needs is the ONE shared derivation (the control plane's card hint
  // reads the same); this function only adds the live state. A declared
  // vault[] counts as a key to store, whatever its entries hold.
  const need = deriveCapabilityAuth({
    tools: credentialRefs.map((credentialRef) => ({ credentialRef })),
    vault: hasVaultRequirement ? [{}] : [],
  });

  // Provider (nango://) takes precedence — it's the OAuth connection step.
  if (need.kind === "provider" && need.provider) {
    const provider = need.provider;
    const connectionId = conn.providerConn.get(provider);
    if (connectionId) {
      // Listed in Nango — but "connected" must mean USABLE. If the health mirror
      // flagged this connection `needs_reauth` (dispatch saw repeated auth
      // failures), report `expired` so the surface offers a reconnect instead of
      // letting the next run 500 on a dead token.
      return {
        required: true,
        kind: "provider",
        provider,
        state: conn.reauthConnIds.has(connectionId) ? "expired" : "connected",
        account: connectionId,
      };
    }
    // Only downgrade to `unavailable` when availability is KNOWN (non-null) and
    // the provider is absent from it. Unknown → `missing`, the connectable state.
    const unavailable = isProviderUnavailable(conn.providerAvailable, provider);
    return {
      required: true,
      kind: "provider",
      provider,
      state: unavailable ? "unavailable" : "missing",
      ...(conn.providerConnFault ? { unverified: conn.providerConnFault } : {}),
    };
  }

  // Real vault credential (vault://<id>) — state from secret-row existence.
  if (need.kind === "vault" && need.secretId !== undefined) {
    return {
      required: true,
      kind: "vault",
      state: conn.vaultExists.has(need.secretId) ? "connected" : "missing",
      account: need.secretId,
      internal: true,
    };
  }

  // A template-local vault ref (not yet a real vault://) or a declared vault[]
  // requirement — needs a key, not yet satisfied.
  if (need.kind === "vault") {
    return { required: true, kind: "vault", state: "missing" };
  }

  // No key of the person's: no credential at all, or only `mcp://` tools (the
  // capability registers its own MCP server; its key, if any, is a vault[]
  // entry and was caught above).
  return { required: false, kind: null, state: "missing" };
}

/**
 * Whether a tool just installed can reach its service, as an install's result
 * says it (`market.install`, kind capability). `state` is null only when no
 * tool needs a connection; a connection that could not be checked is
 * `unverified`, never `connected`.
 */
export interface MarketInstallConnection {
  required: boolean;
  state: CapabilityCardConnection["state"] | "unverified" | null;
}

/**
 * The installed card's connection (`deriveConnection`, what the Tools page
 * draws), said as an install's result: never a second derivation. An
 * unverified read (the broker faulted) is `unverified`, whatever the
 * connectable default `state` holds.
 */
export function installConnectionOfCard(
  connection: CapabilityCardConnection | undefined
): MarketInstallConnection {
  if (!connection?.required) return { required: false, state: null };
  return {
    required: true,
    state: connection.unverified ? "unverified" : connection.state,
  };
}

/**
 * The ONE credential ref a tool's connection is judged by, from its ways to
 * connect (most preferred first; a plain tool has one). With several: the
 * first one already connected (a live provider connection, or an existing
 * `vault://` key); else the first that is a key rather than an OAuth provider
 * (the install params carry a key, so a tool that can run on one never waits
 * on a provider); else the preferred one. Read by the install precheck, the
 * catalog card, the review page's setup and the template proposal, so "this
 * needs a connection" is one rule everywhere (design 26e884d9).
 */
export function connectionRefOf(
  refs: ReadonlyArray<string | null | undefined>,
  conn: Pick<ConnState, "providerConn" | "vaultExists">
): string | null {
  const present = refs.filter((r): r is string => !!r);
  if (present.length <= 1) return present[0] ?? null;
  const connected = present.find((r) => {
    const p = parseCredentialRef(r);
    if (p?.scheme === "nango") return conn.providerConn.has(p.target);
    if (p?.scheme === "vault") return conn.vaultExists.has(p.target);
    return false;
  });
  if (connected) return connected;
  const key = present.find((r) => parseCredentialRef(r)?.scheme !== "nango");
  return key ?? present[0]!;
}

/** Every way to connect a definition tool, most preferred first (one for a plain tool). */
export function toolConnectRefs(
  t: CapabilityAuthToolSource
): Array<string | null> {
  return toolAuthMethods(t).map((m) => m.credentialRef);
}

// ── Status + next action (the state machine, §3 of the north star) ────────────

function computeInstalledStatus(
  connection: CapabilityCardConnection,
  verbs: CapabilityCardVerb[]
): CapabilityCardStatus {
  const connectionOk = !connection.required || connection.state === "connected";
  if (!connectionOk) {
    // A pod that can't offer the provider must not render "Needs connection" —
    // there is no connect action behind it.
    return connection.state === "unavailable"
      ? "unavailable"
      : "needs_connection";
  }

  const enabledCount = verbs.filter((v) => v.enabled).length;
  const total = verbs.length;
  if (enabledCount === 0) {
    // Connection satisfied (or none): a connected pack awaiting enable, or a
    // local pack (no connection) still in draft.
    return connection.required ? "connected" : "draft";
  }
  if (total > 0 && enabledCount === total) return "ready";
  // Some enabled, some not.
  return "partial";
}

/**
 * MOVED to `capability-enable-link.ts` — the ONE "what is blocking this
 * capability" resolver, so the agent-facing doors (MCP discovery, the execute
 * refusal) answer with the SAME hint text and now also carry the deep link to
 * the card where the human performs it. Re-exported here because this module's
 * `nextAction` contract is what the CLI / browser / Raycast read.
 */
export { capabilityNextAction } from "./capability-enable-link.js";

// ── Connection-state snapshot (resilient) ─────────────────────────────────────

/**
 * The ONE derivation of the user's live provider → connectionId map from the
 * broker's connection list: one entry per provider (the first listed), answering
 * "which providers are connected", not which account a call runs as.
 * `loadProviderConnections`
 * (the catalog card and the agent listing `listCapabilities`) and both
 * `connectors.providers` doors (tRPC + Hub REST) read THIS projection, so
 * "which providers are connected, and to what" can never fork across surfaces.
 */
export function providerConnectionMap(
  connections: Array<{ provider: string; connectionId: string }>
): Map<string, string> {
  const map = new Map<string, string>();
  for (const cn of connections) {
    if (!map.has(cn.provider)) map.set(cn.provider, cn.connectionId);
  }
  return map;
}

/**
 * Project ONE provider's `connected` from the canonical connection map — the
 * boolean the `connectors.providers` doors (tRPC + Hub REST) return. `connected`
 * means a live connection is LISTED for the key. The doors' boolean contract has
 * no `expired`/`unavailable`/`unverified` axis (those are the catalog card's
 * richer vocabulary via {@link deriveConnection}), so the reauth health overlay
 * is deliberately NOT folded in here — this keeps the doors' public output
 * identical while the underlying map is derived once.
 */
export function deriveProviderConnection(
  providerConn: Map<string, string>,
  providerKey: string
): { connected: boolean; connectionId?: string } {
  const connectionId = providerConn.get(providerKey);
  return connectionId
    ? { connected: true, connectionId }
    : { connected: false };
}

/**
 * The ONE read of "which providers does this person have connected": the
 * broker's live connection list for `userId`, projected by
 * {@link providerConnectionMap}. `userId` is the person whose data the caller
 * reads (for an agent key, the person it acts for: `resolveKeyIdentity`'s
 * `effectiveUserId`), the same id dispatch lists connections under
 * (`resolveNangoCall`). The catalog card (`loadConnState`) and the agent
 * listing (`listCapabilities`) both read it, so neither can answer from a
 * second source (finding f904dfc1: the listing read persisted pointer rows and
 * said github was not connected while the broker, the catalog and dispatch all
 * had it). Never throws: a broker fault or a failed list is RECORDED as
 * `providerConnFault`, never folded into "not connected"; no broker at all is
 * a fact (`broker: false`, nothing connected).
 */
export async function loadProviderConnections(
  userId: string,
  withAvailability = false,
  withCodeHost = false
): Promise<
  Pick<
    ConnState,
    "providerConn" | "providerAvailable" | "providerConnFault" | "broker"
  >
> {
  let providerConn = new Map<string, string>();
  let providerAvailable: Set<string> | null = null;
  let providerConnFault: ConnState["providerConnFault"] = null;
  const resolved = await resolveBroker("nango");
  const broker = resolved.ok
    ? true
    : resolved.reason === "not-configured"
      ? false
      : null;
  if (!resolved.ok) {
    // No broker at all is a legitimate state (no connectors on this pod).
    if (resolved.reason !== "not-configured") {
      providerConnFault = { reason: resolved.reason, message: resolved.error };
    }
  } else {
    const [listed, declared] = await Promise.all([
      resolved.broker.listConnectionsResult(userId),
      withAvailability
        ? resolved.broker.listIntegrationsResult()
        : Promise.resolve(null),
    ]);
    if (listed.ok) {
      providerConn = providerConnectionMap(listed.connections);
    } else {
      providerConnFault = { reason: listed.reason, message: listed.error };
    }
    // Availability stays null unless the broker actually ANSWERED — see ConnState.
    if (declared?.ok) {
      providerAvailable = declaredProviders(declared.integrations);
    }
  }
  if (withCodeHost) {
    // GitHub is connected through the Control Plane's VERIFIED code-host
    // connection, which the broker never lists: its state joins the same map
    // under its provider key, so every reader answers from one place. A pod
    // with no code host configured has nothing to read (not a fault); a failed
    // read is recorded as a fault, never "not connected".
    const host = await readCodeHostProviderState(userId);
    if (host.connectionId)
      providerConn.set(CODE_HOST_PROVIDER, host.connectionId);
    if (host.configured) providerAvailable?.add(CODE_HOST_PROVIDER);
    if (host.fault && !providerConnFault) providerConnFault = host.fault;
  }
  return { providerConn, providerAvailable, providerConnFault, broker };
}

/** The provider key `code-host://github` is read under (one code host today). */
export const CODE_HOST_PROVIDER = "github";

/**
 * Whether the person has a verified GitHub connection, read live from the
 * Control Plane. `configured: false` = no code host on this pod (nothing to
 * read); a failed read is `fault`, never "not connected".
 */
export async function readCodeHostProviderState(userId: string): Promise<{
  configured: boolean;
  connectionId: string | null;
  fault: { reason: string; message: string } | null;
}> {
  try {
    const read = await readCodeHostConnections({
      podUserId: userId,
      repositories: false,
      timeoutMs: 5_000,
    });
    const first = read.connections[0];
    return {
      configured: true,
      connectionId: first ? first.installationId : null,
      fault: null,
    };
  } catch (err) {
    if (isCodeHostNotConfigured(err)) {
      return { configured: false, connectionId: null, fault: null };
    }
    return {
      configured: true,
      connectionId: null,
      fault: {
        reason: "code_host_read_failed",
        message: err instanceof Error ? err.message : String(err),
      },
    };
  }
}

/**
 * Resolve the user's live provider connections and the set of existing vault
 * secrets referenced by the given refs. The catalog must always render, so a
 * broker fault does not throw — but it is RECORDED (`providerConnFault`) and
 * carried onto every unconnected provider card as `unverified`, so an unread
 * list never reads as "not connected".
 */
export async function loadConnState(
  userId: string,
  vaultSecretIds: string[]
): Promise<ConnState> {
  const { providerConn, providerAvailable, providerConnFault, broker } =
    await loadProviderConnections(userId, true, true);

  // Connection-health mirror (0229): which of this user's capability connections
  // have been marked `needs_reauth` by the dispatch auth-failure signal. Read from
  // the SAME store the CRUD registry owns (`secrets`), so "connected" reflects
  // health, not raw Nango existence. Degrades to empty (all healthy) on failure —
  // the catalog must always render.
  const reauthConnIds = new Set<string>();
  try {
    const unhealthy = await db
      .select({ accountHint: secrets.accountHint })
      .from(secrets)
      .where(
        and(
          isNotNull(secrets.capabilityId),
          eq(secrets.connectionState, "needs_reauth"),
          or(eq(secrets.userId, userId), eq(secrets.isPodWide, true)),
          isNull(secrets.deletedAt)
        )
      );
    for (const r of unhealthy) {
      if (r.accountHint) reauthConnIds.add(r.accountHint);
    }
  } catch {
    // Degrade: no health signal → connections read by existence alone (prior behavior).
  }

  const vaultExists = new Set<string>();
  const vaultMeta = new Map<string, { name: string; service?: string }>();
  if (vaultSecretIds.length > 0) {
    try {
      const rows = await db
        // `name`/`category` ride on the SAME row under the SAME predicate, so
        // the label and the existence claim can never disagree about scope.
        .select({
          id: secrets.id,
          name: secrets.name,
          category: secrets.category,
        })
        .from(secrets)
        .where(
          and(
            inArray(secrets.id, vaultSecretIds),
            // A connection reads "connected" when the caller can actually resolve
            // it: their OWN secret, OR a POD-WIDE (0211) shared vault key they may
            // use without a per-user grant. Matching by id ALONE would let a secret
            // the caller can't resolve read as "connected" (the false-positive that
            // hid the workspace-scope bug and made the CLI skip the key prompt);
            // scoping to own-or-pod-wide keeps the signal truthful for members.
            or(eq(secrets.userId, userId), eq(secrets.isPodWide, true)),
            isNull(secrets.deletedAt)
          )
        );
      for (const r of rows) {
        vaultExists.add(r.id);
        vaultMeta.set(r.id, {
          name: r.name,
          ...(r.category ? { service: r.category } : {}),
        });
      }
    } catch {
      // Degrade: treat all as missing.
    }
  }

  return {
    providerConn,
    providerAvailable,
    providerConnFault,
    vaultExists,
    vaultMeta,
    reauthConnIds,
    broker,
  };
}

// ── Template loading (DB rows + on-disk family templates) ─────────────────────

interface TemplateEntry {
  key: string;
  name: string;
  description?: string | null;
  def: CapabilityDefinition;
}

/**
 * Load every available capability template definition. Reads from the pod-local
 * `capability_template_cache` (fast DB read, no network) — a stale-while-revalidate
 * mirror of the Control-Plane catalog, kept fresh by the background sync job. The
 * CP remains the SINGLE source of truth; the cache only ensures the catalog NEVER
 * blocks on the CP. On a cold first boot (empty cache) `fetchCPCapabilityTemplates`
 * does ONE inline CP fetch to populate it. Never throws — returns [] worst case.
 */
/**
 * @param extraKey — an explicit key/name to resolve even if it's excluded from
 * the default-sync list (syncByDefault=false, e.g. a paid third-party connector
 * like Unipile). Appended via ONE extra by-key CP lookup — see
 * `fetchCPCapabilityTemplateByKey`'s doc for why it's never merged into the
 * cached bulk list. No-op if already present or not found (never throws).
 */
async function loadTemplates(extraKey?: string): Promise<TemplateEntry[]> {
  const cpItems = await fetchCPCapabilityTemplates();
  const entries = cpItems.map((item) => ({
    key: item.key,
    name: item.name,
    description: item.description ?? null,
    def: item.definition,
  }));

  if (extraKey) {
    const lower = extraKey.toLowerCase();
    const alreadyPresent = entries.some(
      (t) => t.key.toLowerCase() === lower || t.name.toLowerCase() === lower
    );
    if (!alreadyPresent) {
      const byKey = await fetchCPCapabilityTemplateByKey(extraKey);
      if (byKey) {
        entries.push({
          key: byKey.key,
          name: byKey.name,
          description: byKey.description ?? null,
          def: byKey.definition,
        });
      }
    }
  }

  return entries;
}

// ── The builder ───────────────────────────────────────────────────────────────

export async function buildCapabilityCatalog(
  ctx: CapabilityCatalogContext
): Promise<CapabilityCard[]> {
  const { workspaceId, userId, extraKey } = ctx;

  // 1. Installed containers visible to the caller: pod-wide (NULL) + this
  //    workspace, narrowed by the user-visible predicate (membership floor).
  const containerRows = await db
    .select()
    .from(capabilities)
    .where(
      and(
        // Pod-wide (NULL) always; the active workspace's own containers ADD to
        // that when a lens is present. NO lens = the canonical FULL FLOOR (every
        // workspace the caller can see, via `userVisibleWhere`) — the same
        // three-state contract `listCapabilityCompositions` (Integrations) uses.
        // The prior `isNull(workspaceId)` narrowing hid the caller's OWN
        // workspace-scoped containers whenever no lens was active, so a
        // workspace-scoped standing capability (e.g. a bridge) showed in
        // Integrations but NOT here, and `nav('capability', id)` — which carries
        // no workspaceId — could not focus it and dumped the user on the list.
        workspaceId
          ? or(
              isNull(capabilities.workspaceId),
              eq(capabilities.workspaceId, workspaceId)
            )
          : undefined,
        userVisibleWhere(capabilities.workspaceId, userId)
      )
    );

  // 2. Member links (tool|skill --member_of--> capability) for those containers.
  const containerIds = containerRows.map((c) => c.id);
  const memberLinks =
    containerIds.length > 0
      ? await db
          .select()
          .from(links)
          .where(
            and(
              eq(links.toType, "capability"),
              inArray(links.toId, containerIds),
              eq(links.linkType, "member_of")
            )
          )
      : [];

  // 2b. ADD-ONS (founder decision D6): an add-on owns no tool. Its actions run
  //     through its BASE's tool rows (`capability --extends--> capability`),
  //     so its connection and its access are the base's: when the base's
  //     access is off, the add-on's card says so and no action reads runnable.
  const extendsLinks =
    containerIds.length > 0
      ? await db
          .select({ fromId: links.fromId, toId: links.toId })
          .from(links)
          .where(
            and(
              eq(links.fromType, "capability"),
              inArray(links.fromId, containerIds),
              eq(links.toType, "capability"),
              eq(links.linkType, "extends")
            )
          )
      : [];
  const baseIdByAddOn = new Map(extendsLinks.map((l) => [l.fromId, l.toId]));
  const loadedContainerIds = new Set(containerIds);
  const unloadedBaseIds = [...new Set(extendsLinks.map((l) => l.toId))].filter(
    (id) => !loadedContainerIds.has(id)
  );
  const baseToolLinks =
    unloadedBaseIds.length > 0
      ? await db
          .select()
          .from(links)
          .where(
            and(
              eq(links.fromType, "tool"),
              eq(links.toType, "capability"),
              inArray(links.toId, unloadedBaseIds),
              eq(links.linkType, "member_of")
            )
          )
      : [];
  const toolLinks = [
    ...memberLinks.filter((l) => l.fromType === "tool"),
    ...baseToolLinks,
  ];

  const memberToolIds = Array.from(new Set(toolLinks.map((l) => l.fromId)));
  const memberSkillIds = Array.from(
    new Set(
      memberLinks.filter((l) => l.fromType === "skill").map((l) => l.fromId)
    )
  );

  // 3. Load member tool + skill rows (the parts the cards fold in), and in the
  //    same read the method rows of a member that has several ways to connect
  //    (its credentials sit there, 0491; they are not members themselves).
  const toolAndMethodRows =
    memberToolIds.length > 0
      ? await db
          .select({
            id: tools.id,
            name: tools.name,
            credentialRef: tools.credentialRef,
            approved: tools.approved,
            // The verb catalog is where `intent` is persisted (`skills` has no
            // such column) — without it the card verbs drop the routing axis.
            capabilities: tools.capabilities,
            methodOf: tools.methodOf,
            metadata: tools.metadata,
            config: tools.config,
            executor: tools.executor,
            kind: tools.kind,
            workspaceId: tools.workspaceId,
            createdBy: tools.createdBy,
            targetVouchedBy: tools.targetVouchedBy,
          })
          .from(tools)
          .where(
            or(
              inArray(tools.id, memberToolIds),
              inArray(tools.methodOf, memberToolIds)
            )
          )
      : [];
  const memberToolIdSet = new Set(memberToolIds);
  const toolRows = toolAndMethodRows.filter((t) => memberToolIdSet.has(t.id));
  /** An anchor's ways to connect, most preferred first (`metadata.authMethod.rank`). */
  const methodRefsByAnchor = new Map<string, string[]>();
  {
    const rankOf = (m: unknown) => {
      const r = (m as { authMethod?: { rank?: unknown } } | null)?.authMethod
        ?.rank;
      return typeof r === "number" ? r : Number.MAX_SAFE_INTEGER;
    };
    const methodRows = toolAndMethodRows
      .filter((t) => t.methodOf && !memberToolIdSet.has(t.id))
      .sort((a, b) => rankOf(a.metadata) - rankOf(b.metadata));
    for (const m of methodRows) {
      if (!m.credentialRef) continue;
      const list = methodRefsByAnchor.get(m.methodOf!) ?? [];
      list.push(m.credentialRef);
      methodRefsByAnchor.set(m.methodOf!, list);
    }
  }
  const skillRows =
    memberSkillIds.length > 0
      ? await db
          .select({
            id: skills.id,
            name: skills.name,
            description: skills.description,
            approved: skills.approved,
            parameters: skills.parameters,
            metadata: skills.metadata,
            category: skills.category,
            kind: skills.kind,
          })
          .from(skills)
          .where(inArray(skills.id, memberSkillIds))
      : [];

  const toolById = new Map(toolRows.map((t) => [t.id, t]));
  const skillById = new Map(skillRows.map((s) => [s.id, s]));

  // 4. Available templates (DB + on-disk family set).
  const templates = await loadTemplates(extraKey);
  const templateByName = new Map<string, TemplateEntry>();
  for (const t of templates) templateByName.set(t.name.toLowerCase(), t);

  // 5. Connection snapshot — gather every real vault://<id> referenced by member
  //    tools so the secret-existence check is ONE query.
  const vaultSecretIds: string[] = [];
  for (const t of toolAndMethodRows) {
    const m = t.credentialRef ? /^vault:\/\/(.+)$/.exec(t.credentialRef) : null;
    if (m) vaultSecretIds.push(m[1]);
  }
  const conn = await loadConnState(userId, vaultSecretIds);
  // A tool, or one of its ways to connect, whose shared key does not go out.
  const stoppedRows = await rowsWithWaitingKey(toolAndMethodRows);
  const stopped = new Set(
    toolAndMethodRows
      .filter((t) => stoppedRows.has(t.id))
      .map((t) => t.methodOf ?? t.id)
  );

  // 6. What the execute door can actually launch, per container — the SAME
  //    registry read + runnable projection `GET /capabilities/actions` serves.
  //    Only under a workspace lens: that door requires one, and the pod-altitude
  //    registry sees pod-wide rows only, so it would under-report a lens-less
  //    catalog's workspace containers. Without a lens `launchable` stays
  //    unmeasured (`null`), never guessed `false`. A failed read throws —
  //    it must not render as "not runnable".
  //    The same read also gives each verb's run posture (`governance`), so a
  //    card's label honours the lens's grant exactly as the actions door does.
  const [
    { listCapabilities },
    { runnableVerbIdsByContainer, runPostureByContainer },
    { SYNAP_CORE_DEFINITION },
    { catalogVerbPosture },
  ] = await Promise.all([
    import("./capability-registry.js"),
    import("./action-projection.js"),
    import("./ensure-synap-core.js"),
    import("./run-posture.js"),
  ]);
  const lensCapabilities = workspaceId
    ? await listCapabilities({ workspaceId, userId })
    : null;
  const postureByContainer = lensCapabilities
    ? runPostureByContainer(lensCapabilities)
    : null;
  const runnableByContainer = lensCapabilities
    ? runnableVerbIdsByContainer(lensCapabilities)
    : null;

  // ── Installed cards ─────────────────────────────────────────────────────────
  const cards: CapabilityCard[] = [];
  const installedNames = new Set<string>();
  const installedKeys = new Set<string>();

  for (const container of containerRows) {
    installedNames.add(container.name.toLowerCase());

    const myLinks = memberLinks.filter((l) => l.toId === container.id);
    // An add-on's tools are its base's (2b above).
    const baseId = baseIdByAddOn.get(container.id);
    const myTools = toolLinks
      .filter(
        (l) =>
          l.toId === container.id || (baseId !== undefined && l.toId === baseId)
      )
      .map((l) => toolById.get(l.fromId))
      .filter((t): t is NonNullable<typeof t> => !!t);
    // An anchor (several ways to connect) is judged by its method rows.
    const myToolRefs = myTools.map((t) => {
      const methodRefs = methodRefsByAnchor.get(t.id);
      return methodRefs
        ? connectionRefOf(methodRefs, conn)
        : (t.credentialRef ?? null);
    });
    // The gate's own predicate on each tool row: one that is off refuses
    // every run that calls through it (see `toolsOff`).
    const toolsOff = myTools
      .filter((t) => approvalRefusesRun(t) || stopped.has(t.id))
      .map((t) => {
        const { hosts, digest } = sendsTo(t.id, toolAndMethodRows);
        return {
          id: t.id,
          name: t.name,
          ...(stopped.has(t.id) ? { sharedKey: true as const } : {}),
          ...(hosts.length > 0 ? { hosts } : {}),
          digest,
        };
      });

    const connection = deriveConnection(myToolRefs, false, conn);

    const mySkills = myLinks
      .filter((l) => l.fromType === "skill")
      .map((l) => skillById.get(l.fromId))
      .filter((s): s is NonNullable<typeof s> => !!s);

    // verbId (= backing skill NAME) → declared routing intent, off the member
    // tools' verb catalogs. `ToolVerbCatalogEntry.id` IS the requiring skill's
    // name, which is exactly the `verbId` a card verb carries, so the join is
    // by that key and nothing else.
    const intentByVerbId = new Map<string, string>();
    for (const t of myTools) {
      for (const entry of t.capabilities ?? []) {
        if (entry?.intent) intentByVerbId.set(entry.id, entry.intent);
      }
    }

    const verbs: CapabilityCardVerb[] = mySkills.map((s) => {
      const type = verbType(s.name, s.metadata, s.kind);
      // The gate's own predicate, never a second spelling of it (509c9358).
      const enabled = !approvalRefusesRun(s);
      // `skills.category` is the first-class column the capability applier
      // persists from the definition; `metadata.category` is a tolerated
      // fallback for rows tagged out-of-band.
      const category =
        s.category ??
        (typeof (s.metadata as Record<string, unknown> | null)?.category ===
        "string"
          ? ((s.metadata as Record<string, unknown>).category as string)
          : undefined);
      const connectionOk =
        !connection.required || connection.state === "connected";
      // Under a lens, "runnable" is the execute door's own answer (the runnable
      // projection), still narrowed by this card's LIVE connection health — the
      // registry reads a stored connection pointer, the card reads Nango + the
      // reauth mirror. Without a lens it is unmeasured: enabled + connected.
      const projected = runnableByContainer
        ? (runnableByContainer.get(container.id)?.has(s.name) ?? false)
        : true;
      return {
        verbId: s.name,
        skillId: s.id,
        label: s.name,
        description: s.description ?? null,
        type,
        enabled,
        governance: catalogVerbPosture(
          s,
          postureByContainer?.get(container.id)?.get(s.name)
        ),
        runnable: enabled && connectionOk && projected && toolsOff.length === 0,
        params: extractParamNames(s.parameters),
        paramsSchema: extractParamsSchema(s.parameters),
        ...(category ? { category } : {}),
        ...(intentByVerbId.has(s.name)
          ? { intent: intentByVerbId.get(s.name)! }
          : {}),
      };
    });

    const credentialRef = myToolRefs.find((r): r is string => !!r);
    const anatomy: CapabilityCard["anatomy"] = {
      tools: myTools.map((t) => t.name),
      skills: mySkills.map((s) => s.name),
      ...(credentialRef ? { credential: credentialRef } : {}),
    };

    const status = computeInstalledStatus(connection, verbs);

    // Recover the stable key by matching the container name to a known template.
    const matchedTemplate = templateByName.get(container.name.toLowerCase());
    const key = matchedTemplate?.key ?? container.id;
    if (matchedTemplate) installedKeys.add(matchedTemplate.key);

    cards.push({
      id: container.id,
      key,
      name: container.name,
      description: container.description ?? null,
      source: "installed",
      status,
      ...(connection.required || connection.kind ? { connection } : {}),
      verbs,
      anatomy,
      ...(toolsOff.length > 0 ? { toolsOff } : {}),
      installParams: matchedTemplate
        ? extractInstallParams(matchedTemplate.def)
        : [],
      // Same identity `ensureSynapCore` converges on: the pod-wide container
      // carrying the definition's name.
      ...(container.workspaceId === null &&
      container.name === SYNAP_CORE_DEFINITION.name
        ? { builtIn: true as const }
        : {}),
      nextAction: capabilityNextAction(
        status,
        container.name,
        connection,
        container.id,
        runnableByContainer ? verbs.some((v) => v.runnable) : undefined,
        toolsOff.length
      ),
    });
  }

  // ── Available cards (templates with no installed container) ──────────────────
  for (const tpl of templates) {
    if (installedNames.has(tpl.name.toLowerCase())) continue;
    if (installedKeys.has(tpl.key)) continue;

    const def = tpl.def;
    const toolRefs = (def.tools ?? []).map((t) =>
      connectionRefOf(toolConnectRefs(t), conn)
    );
    const hasVaultRequirement = (def.vault?.length ?? 0) > 0;
    const connection = deriveConnection(toolRefs, hasVaultRequirement, conn);

    // Verbs come from the template's skills — none enabled (not installed yet).
    const verbs: CapabilityCardVerb[] = (def.skills ?? []).map((s) => {
      // Honor an explicit `metadata.verbType` override on an AVAILABLE verb too —
      // it was previously only read for installed rows, so the same template
      // rendered a different `type` before vs after install.
      const type = verbType(s.name, s.metadata, s.kind);
      return {
        verbId: s.name,
        skillId: null,
        label: s.name,
        description: s.description ?? null,
        type,
        enabled: false,
        // Not installed: no grant can exist yet — the label is what an agent's
        // run would meet once it is, with the grant still unissued.
        governance: catalogVerbPosture(s, undefined),
        runnable: false,
        params: extractParamNames(s.parameters),
        paramsSchema: extractParamsSchema(s.parameters),
        ...(s.category ? { category: s.category } : {}),
        // The template's own skill def carries `intent` (CapabilitySkillDef) —
        // the same field the applier later projects onto the tool verb catalog,
        // so an available card and its installed twin agree.
        ...(s.intent ? { intent: s.intent } : {}),
      };
    });

    const tplCredential =
      toolRefs.find((r): r is string => !!r) ??
      (hasVaultRequirement ? "vault" : undefined);
    const anatomy: CapabilityCard["anatomy"] = {
      tools: (def.tools ?? []).map((t) => t.name),
      skills: (def.skills ?? []).map((s) => s.name),
      ...(tplCredential ? { credential: tplCredential } : {}),
    };

    cards.push({
      id: null,
      key: tpl.key,
      name: tpl.name,
      description: tpl.description ?? null,
      source: "available",
      status: "available",
      ...(connection.required || connection.kind ? { connection } : {}),
      verbs,
      anatomy,
      installParams: extractInstallParams(def),
      nextAction: capabilityNextAction("available", tpl.name, connection),
    });
  }

  if (!ctx.key) return cards;
  const wanted = ctx.key.toLowerCase();
  return cards.filter(
    (c) => c.key.toLowerCase() === wanted || c.id?.toLowerCase() === wanted
  );
}
