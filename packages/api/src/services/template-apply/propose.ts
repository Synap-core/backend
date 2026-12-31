/**
 * The ONE door that turns a template install into a governed request: the
 * checks a template apply must pass before anything is filed
 * (`admitTemplateApply`), then the filing itself (`proposeTemplateApply`).
 *
 * Extracted from Hub `POST /packages/apply` (onboarding A6) so the Hub door,
 * the IS `propose_workspace_template` seam and the onboarding setup
 * (`services/onboarding/setup.ts`) file the SAME proposal: one payload, read
 * by one approve executor (`workspace/create`, or `workspace/update` for a
 * slug already installed), which runs the one template apply as the approver.
 * Only the filing is shared; what a granted (direct) install does next stays
 * with its door.
 *
 * The payload keeps `source: "packages.apply"` whatever door filed it: the
 * approve executors key on it (layer 2 always runs; a template update routes
 * through the create body). The filing door is named by `via`, as
 * `workspaces.ensureTemplate` already does.
 */
import { randomUUID } from "node:crypto";
import {
  db,
  getRequestGrant,
  leaveOutDeletedTypes,
  preflightWorkspaceFromDefinition,
  withoutAutomationsOn,
  type WorkspaceDefinitionInput,
} from "@synap/database";
import { grantDeniedKey } from "../../utils/grant-write-check.js";
import { resolveWorkspaceTemplate } from "../capabilities/resolve-workspace-template.js";
import { catalogListing } from "./catalog-copy.js";
import type { z } from "zod";
import type { PackageApplySchema } from "../../routers/hub-protocol/rest/packages.js";
import { checkPermissionOrPropose } from "../../utils/permission-check.js";
import { installedTemplateSpace } from "../installed-template-space.js";
import {
  packageCapabilityKey,
  summarizePackageContents,
  type PackageContentsContext,
  type PackageContentsSummary,
} from "../package-contents-summary.js";
import { resolvePreflightComposeTarget } from "../preflight-compose-target.js";
import { resolveDependencyProfiles } from "../dependency-profiles.js";
import { catalogVersionNow } from "./given-version.js";
import { checkOneSpacePerDomain } from "../workspace-creation-service.js";
import type { SpaceUpdatePreview } from "../package-updates/space-update-preview-rows.js";

export type PackageApplyBody = z.infer<typeof PackageApplySchema>;

type OneSpaceRefusal = Extract<
  Awaited<ReturnType<typeof checkOneSpacePerDomain>>,
  { action: "refuse" }
>;
type Preflight = Awaited<ReturnType<typeof preflightWorkspaceFromDefinition>>;

export type TemplateApplyAdmission =
  | { ok: true }
  /** A second space of a domain: typed `exists`, never filed. */
  | {
      ok: false;
      refusal: "one-space-per-domain";
      reply: OneSpaceRefusal["reply"];
    }
  /** A structural conflict with the live pod catalog (`force` never bypasses). */
  | { ok: false; refusal: "preflight"; preflight: Preflight };

/**
 * What every caller is refused BEFORE governance, so nothing is proposed that
 * could not apply: one space per domain (a fresh create only — installing
 * onto `targetWorkspaceId` mints nothing), then the write-free preflight
 * against the LIVE pod catalog (a compose apply resolves against the base it
 * would reconcile onto).
 */
export async function admitTemplateApply(input: {
  userId: string;
  body: PackageApplyBody;
}): Promise<TemplateApplyAdmission> {
  const { userId, body } = input;
  if (!body.targetWorkspaceId) {
    const packageSlug = body._meta?.slug?.trim() || undefined;
    const verdict = await checkOneSpacePerDomain({
      userId,
      packageSlug,
      idempotencyKey: packageSlug,
      workspaceName: body.workspaceName,
    });
    if (verdict.action === "refuse")
      return {
        ok: false,
        refusal: "one-space-per-domain",
        reply: verdict.reply,
      };
  }
  const preflight = await preflightWorkspaceFromDefinition(
    await preflightInput(userId, body)
  );
  return preflight.ok
    ? { ok: true }
    : { ok: false, refusal: "preflight", preflight };
}

/** What the preflight of a body reads: the space or the base it lands on. */
const preflightInput = async (userId: string, body: PackageApplyBody) => ({
  definition: body as unknown as WorkspaceDefinitionInput,
  userId,
  composeTarget: await resolvePreflightComposeTarget({
    definition: body,
    userId,
    targetWorkspaceId: body.targetWorkspaceId,
  }),
  dependencyProfiles: await resolveDependencyProfiles(body),
});

export type ProposeTemplateApplyResult =
  | { kind: "denied"; reason: string }
  | { kind: "proposed"; proposalId: string }
  /** The gate let the caller write directly: its door applies the template. */
  | { kind: "granted" };

/**
 * The named permission an app asks for to install a package into the
 * person's pod (L7 "Add to my pod", focus plan b5e5cbfc; research 1993e7ed
 * section 5): `package.install`, requested in the app's `synap_requests` and
 * ticked by the person on the consent screen. It permits THIS act at rung 0
 * (the key's grant) in place of the broader `workspace.create` /
 * `workspace.update`, and only for a package the CATALOG fixes, never for
 * content the app wrote (`routeNamedInstall`). Every later rung runs as for
 * any write, by how an app's token acts (`podAppActsAs`,
 * routers/oauth/config.ts): a Synap app acts as the PERSON, whose own click
 * applies a catalog package directly; every other app acts as its own AGENT,
 * whose install is floored to a proposal (governance rung 2.09). The space
 * pin holds for an update of a space; a fresh install makes a new space,
 * which no pin names (`namedPermissionPermits`).
 */
export const PACKAGE_INSTALL_PERMISSION = "package.install" as const;

/** The named permission as the gate reads it, for the space the apply lands in. */
function packageInstallPermission(workspaceId: string | null) {
  return { subject: "package", action: "install", workspaceId };
}

/**
 * What an apply body may carry beside a catalog reference: which package
 * (`_meta.slug`, `_meta.version`) and where it goes. Anything else is package
 * CONTENT the caller wrote.
 */
const CATALOG_REFERENCE_PLACEMENT_KEYS = [
  "targetWorkspaceId",
  "projectId",
  "projectName",
  "agentUserId",
] as const;
const CATALOG_REFERENCE_KEYS: ReadonlySet<string> = new Set([
  "_meta",
  ...CATALOG_REFERENCE_PLACEMENT_KEYS,
]);
const CATALOG_REFERENCE_META_KEYS: ReadonlySet<string> = new Set([
  "slug",
  "version",
]);

/**
 * How an install a key reaches ONLY through `package.install` goes (the key's
 * grant does not hold `workspace.create` / `workspace.update` itself):
 *  - `unchanged`: no grant, or the grant reaches the install without the
 *    named permission: nothing here changes it.
 *  - `catalog`: the request is a CATALOG REFERENCE (a slug, an optional
 *    version, where it goes; no content) to a package the official catalog
 *    holds at that version: the door installs the catalog's own definition
 *    (`definition`), so what applies is fixed by the catalog, never by the
 *    request.
 *  - `review`: anything else (content the app wrote, a slug no catalog holds,
 *    another version): ONE proposal the person approves, whoever holds the
 *    token (`proposeTemplateApply` without `catalogFixed`), and no data
 *    change runs.
 * The person's consent at sign-in is to installing packages, never a blank
 * cheque for whatever an app sends (review finding 6, 2026-11-05).
 */
export type NamedInstallRoute =
  | { kind: "unchanged" }
  | {
      kind: "catalog";
      definition: Record<string, unknown>;
      version: string | null;
    }
  | { kind: "review" };

/**
 * Does the calling key reach this install ONLY through `package.install`
 * (its grant holds neither `workspace.create` / `workspace.update` for it, and
 * the named permission does)? Pure: it records no denial.
 */
async function installRidesNamedPermissionOnly(
  body: PackageApplyBody,
  existingSpace: { id: string } | null
): Promise<boolean> {
  const grant = getRequestGrant();
  if (!grant) return false;
  const write = {
    subjectType: "workspace",
    action: body.targetWorkspaceId || existingSpace ? "update" : "create",
    workspaceId: body.targetWorkspaceId ?? null,
  };
  if (!(await grantDeniedKey(write, grant))) return false;
  const named = packageInstallPermission(
    body.targetWorkspaceId ?? existingSpace?.id ?? null
  );
  return !(await grantDeniedKey({ ...write, namedPermission: named }, grant));
}

/** A body that names a package and says where it goes, with no content. */
function isCatalogReference(
  raw: Record<string, unknown>,
  packageSlug: string | undefined
): boolean {
  const meta = raw._meta;
  return (
    !!packageSlug &&
    Object.keys(raw).every((k) => CATALOG_REFERENCE_KEYS.has(k)) &&
    (meta === undefined ||
      (typeof meta === "object" &&
        meta !== null &&
        Object.keys(meta).every((k) => CATALOG_REFERENCE_META_KEYS.has(k))))
  );
}

/**
 * The same request from a caller `routeNamedInstall` leaves unchanged (a
 * person's session: the marketplace site's Install). The POD reads the
 * template, at the level it declares to the catalog, so nobody sends it a
 * version it is too old for. Only what installs is decided here: who may
 * install, and what is proposed, stay the door's.
 *
 * null = the body carries content, installed as sent. `missing` = the catalog
 * gives this pod no such template (or another version); `unreadable` = it
 * lists it, or may, and could not be read. Either way nothing installs: never
 * an empty space, and never the older copy built into the image.
 */
export async function resolveCatalogReference(input: {
  raw: Record<string, unknown>;
  body: PackageApplyBody;
}): Promise<
  | Extract<NamedInstallRoute, { kind: "catalog" }>
  | { kind: "missing" | "unreadable"; slug: string }
  | null
> {
  const slug = input.body._meta?.slug?.trim() || undefined;
  if (!slug || !isCatalogReference(input.raw, slug)) return null;
  const resolved = await resolveWorkspaceTemplate(slug);
  if (!resolved || resolved.source === "bundle")
    return {
      kind:
        (await catalogListing(slug)) === "absent" ? "missing" : "unreadable",
      slug,
    };
  const asked = input.body._meta?.version;
  if (asked !== undefined && asked !== resolved.version)
    return { kind: "missing", slug };
  return {
    kind: "catalog",
    definition: resolved.packageDefinition as unknown as Record<
      string,
      unknown
    >,
    version: resolved.version ?? null,
  };
}

export async function routeNamedInstall(input: {
  userId: string;
  raw: Record<string, unknown>;
  body: PackageApplyBody;
}): Promise<NamedInstallRoute> {
  if (!getRequestGrant()) return { kind: "unchanged" };
  const { raw, body } = input;
  const packageSlug = body._meta?.slug?.trim() || undefined;
  const existingSpace =
    !body.targetWorkspaceId && packageSlug
      ? await installedTemplateSpace(packageSlug, input.userId)
      : null;
  // The grant reaches the install by itself, or the named permission does
  // not reach it either (rung 0 decides as before): not this path.
  if (!(await installRidesNamedPermissionOnly(body, existingSpace)))
    return { kind: "unchanged" };

  if (!packageSlug || !isCatalogReference(raw, packageSlug))
    return { kind: "review" };
  const resolved = await resolveWorkspaceTemplate(packageSlug);
  if (!resolved) return { kind: "review" };
  const asked = body._meta?.version;
  if (asked !== undefined && asked !== resolved.version)
    return { kind: "review" };
  return {
    kind: "catalog",
    definition: resolved.packageDefinition as unknown as Record<
      string,
      unknown
    >,
    version: resolved.version ?? null,
  };
}

/**
 * The apply body a `catalog` route installs: the catalog's own definition,
 * with only where it goes taken from the request (`targetWorkspaceId`,
 * `projectId`, `projectName`, `agentUserId`) and the slug it was asked by.
 * The caller parses it (`PackageApplySchema`) as any apply body.
 */
export function expandCatalogReference(
  raw: Record<string, unknown>,
  route: Extract<NamedInstallRoute, { kind: "catalog" }>
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...route.definition };
  for (const k of CATALOG_REFERENCE_PLACEMENT_KEYS)
    if (raw[k] !== undefined) out[k] = raw[k];
  const defMeta =
    typeof route.definition._meta === "object" && route.definition._meta
      ? (route.definition._meta as Record<string, unknown>)
      : {};
  const askedMeta = raw._meta as { slug?: unknown } | undefined;
  out._meta = {
    ...defMeta,
    slug: askedMeta?.slug,
    ...(route.version ? { version: route.version } : {}),
  };
  return out;
}

/**
 * File the template apply through `checkPermissionOrPropose`. The FULL body
 * is stored as `definition`, so the approve executor re-runs the apply from
 * it. A slug some space already holds is a template UPDATE of that space
 * (`operation: "template_update"`, the space as target, under its real name);
 * installing onto `targetWorkspaceId` is an update of THAT space, so RBAC
 * checks the caller's role on it.
 *
 * A person who is not a pod admin, or their agent, proposes too: a template
 * reaches the whole pod, so the gate files it as a request only a pod admin
 * approves (its template rung, `services/capabilities/install-scope.ts`;
 * finding e5d12f7d).
 * An agent (`agentUserId`) always proposes, in every pod mode: a template
 * install is an INSTALL, and installs ask (founder, 17 Dec 2026: "Space-pack
 * installs keep approval"), so a fresh install is forced to a proposal even
 * where the agent's key holds `workspace.create` (the AI preset's inside
 * class, which a blank space follows the pod's mode for) and the optimistic
 * pod yields rung 2.09; `workspace/update` is an ADMIN action. An update
 * stays a proposal even when the agent's key grant leaves out
 * `workspace.update` (`proposeBeyondGrant`); a create beyond the grant is
 * denied. A key holding `package.install` (PACKAGE_INSTALL_PERMISSION) is
 * permitted the install at rung 0, then governed like any write.
 */
/** Why an agent's template install is a proposal in every pod mode. */
export const AGENT_TEMPLATE_INSTALL_REASON =
  "Installing a space pack is an install, so it asks you first, whatever the pod's mode.";

export async function proposeTemplateApply(input: {
  userId: string;
  agentUserId?: string;
  body: PackageApplyBody;
  /** The door that filed it, when it is not the Hub `/packages/apply`. */
  via?: string;
  /**
   * The body IS the official catalog's definition (`routeNamedInstall` said
   * `catalog`, or a door that installs from the catalog). Without it, an
   * install the key reaches only through `package.install` is content the
   * caller wrote: filed as ONE proposal even on a person's token (the gate's
   * untrusted-issuer rung), never applied directly. Safe by default. Kept on
   * the request: approving it is then a read of the catalog, never a body sent.
   */
  catalogFixed?: boolean;
  /**
   * What approving changes on the space it updates
   * (`package-updates/space-update-preview.ts`): stored on a template update
   * as `updatePreview`, drawn as the card's rows. Ignored on a fresh install.
   */
  updatePreview?: SpaceUpdatePreview;
}): Promise<ProposeTemplateApplyResult> {
  const { userId, agentUserId, body } = input;
  const packageSlug = body._meta?.slug?.trim() || undefined;
  const existingSpace =
    !body.targetWorkspaceId && packageSlug
      ? await installedTemplateSpace(packageSlug, userId)
      : null;
  const isUpdate = !!(body.targetWorkspaceId || existingSpace);
  // Said on the request, so the person reads it before they approve; and what
  // comes is listed without it.
  const { notAdded } = await preflightWorkspaceFromDefinition(
    await preflightInput(userId, body)
  );
  const comes = notAdded
    ? await leaveOutDeletedTypes(db, {
        definition: body as unknown as WorkspaceDefinitionInput,
        workspaceId:
          body.targetWorkspaceId ?? existingSpace?.id ?? randomUUID(),
        userId,
      })
    : undefined;
  // What the catalog offered when this was asked: an approval applies this body
  // unless the catalog has moved since (`approvedBodyStanding`).
  const catalogVersionThen =
    packageSlug && !input.catalogFixed
      ? await catalogVersionNow(packageSlug)
      : undefined;
  const review =
    !input.catalogFixed &&
    (await installRidesNamedPermissionOnly(body, existingSpace));
  const perm = await checkPermissionOrPropose({
    userId,
    agentUserId,
    workspaceId: body.targetWorkspaceId ?? null,
    subjectType: "workspace",
    action: isUpdate ? "update" : "create",
    // An agent's key whose grant leaves out `workspace.update` (the AI
    // preset: "Space administration") ASKS for a template update instead of
    // being refused (founder, 2026-11-02): a pending proposal the person
    // approves; the key itself still cannot apply it. A fresh install
    // (`workspace.create`) stays refused.
    proposeBeyondGrant: isUpdate,
    // `package.install` permits this act at rung 0 (see above).
    grantNamedPermission: packageInstallPermission(
      body.targetWorkspaceId ?? existingSpace?.id ?? null
    ),
    // An agent's space-pack install asks in every mode (see above). Words:
    // the template rung's own why.
    ...(agentUserId
      ? {
          forcePropose: true,
          forcedForMemberReason: AGENT_TEMPLATE_INSTALL_REASON,
        }
      : {}),
    // App-written content reaching the install only through the named
    // permission: always reviewed, even on a person's token (`catalogFixed`).
    ...(review ? { issuer: { kind: "connector", trusted: false } } : {}),
    data: {
      name:
        existingSpace?.name ??
        body.workspaceName ??
        body._meta?.slug ??
        "untitled",
      ...(existingSpace
        ? { id: existingSpace.id, operation: "template_update" }
        : {}),
      ...(existingSpace && input.updatePreview
        ? { updatePreview: input.updatePreview }
        : {}),
      definition: body,
      ...(notAdded && !existingSpace ? { notAdded } : {}),
      // What approving brings — spaces, kinds, views, what waits on a
      // connection, and layer 2 — so the approval card shows it.
      contents: await resolvePackageContents(
        comes
          ? {
              ...(comes.definition as unknown as PackageApplyBody),
              automations: withoutAutomationsOn(
                body.automations ?? [],
                comes.types
              ).kept,
            }
          : body
      ),
      workspaceName: body.workspaceName,
      templateId: body._meta?.slug,
      packageSlug: body._meta?.slug,
      packageVersion: body._meta?.version,
      workspaceType: body.workspaceType,
      proposalId: packageSlug,
      createdBy: "provisioning",
      source: "packages.apply",
      ...(input.catalogFixed ? { bodyFromCatalog: true } : {}),
      ...(catalogVersionThen === undefined ? {} : { catalogVersionThen }),
      ...(input.via ? { via: input.via } : {}),
      ...(body.targetWorkspaceId
        ? { targetWorkspaceId: body.targetWorkspaceId }
        : {}),
    },
  });
  if ("denied" in perm && perm.denied)
    return { kind: "denied", reason: perm.reason };
  if (
    "proposalId" in perm &&
    perm.proposalId &&
    !("granted" in perm && perm.granted)
  )
    return { kind: "proposed", proposalId: perm.proposalId };
  return { kind: "granted" };
}

/**
 * `summarizePackageContents` with what the body cannot say by itself: what
 * each capability needs connected (its definition: inline, else the pod's
 * catalog cache — a local read, never the network) and the names of the
 * spaces it requires (the template resolver, which works offline). A read
 * that fails leaves its keys unread, never "needs nothing".
 */
export async function resolvePackageContents(
  body: PackageApplyBody
): Promise<PackageContentsSummary> {
  const connections = new Map<
    string,
    { kind: "provider" | "vault"; provider?: string; name?: string } | null
  >();
  const definitions = new Map<string, Record<string, unknown>>();
  const templateKeys: string[] = [];
  for (const entry of body.capabilities ?? []) {
    const key = packageCapabilityKey(entry);
    if (!key) continue;
    const inline = (entry as { definition?: unknown }).definition;
    if (inline && typeof inline === "object")
      definitions.set(key, inline as Record<string, unknown>);
    else templateKeys.push(key);
  }
  if (templateKeys.length > 0) {
    try {
      const { queryCatalogCache } =
        await import("../capabilities/catalog-cache-query.js");
      for (const row of await queryCatalogCache({ kind: "capability" }))
        if (row.definition && templateKeys.includes(row.slug))
          definitions.set(row.slug, row.definition);
    } catch {
      // Unread: those keys stay out of `connections` (→ `waitsOnUnread`).
    }
  }
  if (definitions.size > 0) {
    const { deriveConnection, connectionRefOf, toolConnectRefs } =
      await import("../capabilities/capability-catalog.js");
    // No live connection state: what the capability REQUIRES, not whether
    // this person already connected it.
    const none = {
      providerConn: new Map<string, string>(),
      providerAvailable: null,
      vaultExists: new Set<string>(),
      vaultMeta: new Map<string, { name: string; service?: string }>(),
      reauthConnIds: new Set<string>(),
    };
    for (const [key, def] of definitions) {
      const tools = Array.isArray(def.tools)
        ? (def.tools as Array<Parameters<typeof toolConnectRefs>[0] | null>)
        : [];
      const need = deriveConnection(
        // Several ways to connect: judged by the one that can work.
        tools.map((t) =>
          t ? connectionRefOf(toolConnectRefs(t), none) : null
        ),
        Array.isArray(def.vault) && def.vault.length > 0,
        none
      );
      const name = typeof def.name === "string" ? def.name : undefined;
      connections.set(
        key,
        need.required && need.kind
          ? {
              kind: need.kind,
              ...(need.kind === "provider" && need.provider
                ? { provider: need.provider }
                : {}),
              ...(name ? { name } : {}),
            }
          : null
      );
    }
  }

  const spaceNames = new Map<string, string>();
  const required = (body.dependencies ?? []).filter(
    (d) =>
      (d.kind ?? "workspace") === "workspace" &&
      (d.relation ?? "require") === "require"
  );
  if (required.length > 0) {
    const { resolveWorkspaceTemplate } =
      await import("../capabilities/resolve-workspace-template.js");
    for (const dep of required) {
      try {
        const name = (await resolveWorkspaceTemplate(dep.slug))
          ?.packageDefinition.workspaceName;
        if (name) spaceNames.set(dep.slug, name);
      } catch {
        // A name is a label: the space is still listed, by its slug.
      }
    }
  }
  const context: PackageContentsContext = { connections, spaceNames };
  return summarizePackageContents(body, context);
}
