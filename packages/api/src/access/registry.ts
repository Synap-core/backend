/**
 * Visibility registry — the actual per-table scoping declarations.
 *
 * Importing this module registers every scoped table. `access/index.ts` imports
 * it for its side effects so the registry is populated before any route reads
 * through `scopedDb()`. Add a line here when a new workspace/user-scoped table
 * becomes readable through the access layer — the read tripwire will tell you
 * when one is missing.
 */

import {
  db,
  activeRendererBindingWhere,
  podSharedFacetGrantWhere,
} from "@synap/database";
import {
  automations,
  automationRuns,
  mcpServers,
  cellInstances,
  roles,
  channels,
  artifacts,
  tools,
  playbooks,
  links,
  playbookRuns,
  relationDefs,
  widgetDefinitions,
  intelligenceCommands,
  entities,
  documents,
  documentBlockNames,
  relations,
  entityFacets,
  proposals,
  secrets,
  apiKeys,
  notifications,
  feeds,
  inboxItems,
  proposalSnoozes,
  messagingAccounts,
  sourceConfigs,
  sourceSubscriptions,
  boxRuns,
  installations,
  installationBindings,
  hostJobs,
  devices,
  inboundDeliveries,
  userPreferences,
  userResourceState,
  libraryGroups,
  codeHostLandings,
  handsOffWindows,
  agentConfigs,
  personalities,
  focusSessions,
  sessionEvaluations,
  sessionRunners,
  rendererBindings,
  projects,
  projectTracks,
  trackParticipants,
  views,
  resourceShares,
  events,
  waits,
  eventOutbox,
} from "@synap/database/schema";
import { and, eq, inArray, isNotNull, isNull, or } from "drizzle-orm";
import type { AccessContext } from "./context.js";
import { registerVisibility } from "./visibility.js";
import { projectVisibleWhere } from "./project-visibility.js";
import { channelVisibilityWhere } from "../utils/channel-visibility.js";
import {
  sessionReadableWhere,
  sessionEvaluationReadableWhere,
  sessionRunnerReadableWhere,
} from "./session-visibility.js";
import { eventVisibleWhere } from "./event-visibility.js";
import { personalityVisibleWhere } from "./personality-visibility.js";
import { accessScopeWhere } from "../utils/project-scope.js";
import { viewReadableWhere } from "../utils/view-visibility.js";
import {
  ownerPrivateVisibleWhere,
  workspaceLensWhere,
} from "../utils/user-visible-where.js";

// ── Workspace-scoped: visible = pod-wide (NULL) OR a workspace the user is in ──
registerVisibility({
  table: automations,
  query: () => db.query.automations,
  rule: {
    kind: "workspace",
    workspaceColumn: automations.workspaceId,
    nullWorkspaceMeans: "podGlobalConfig",
  },
});
registerVisibility({
  table: automationRuns,
  query: () => db.query.automationRuns,
  rule: {
    kind: "workspace",
    workspaceColumn: automationRuns.workspaceId,
    nullWorkspaceMeans: "podGlobalConfig",
  },
});
registerVisibility({
  table: mcpServers,
  query: () => db.query.mcpServers,
  rule: {
    kind: "workspace",
    workspaceColumn: mcpServers.workspaceId,
    nullWorkspaceMeans: "podGlobalConfig",
  },
});
registerVisibility({
  table: cellInstances,
  query: () => db.query.cellInstances,
  rule: {
    kind: "workspace",
    workspaceColumn: cellInstances.workspaceId,
    nullWorkspaceMeans: "podGlobalConfig",
  },
});
registerVisibility({
  table: roles,
  query: () => db.query.roles,
  rule: {
    kind: "workspace",
    workspaceColumn: roles.workspaceId,
    nullWorkspaceMeans: "podGlobalConfig",
  },
});
registerVisibility({
  table: channels,
  query: () => db.query.channels,
  // Channels need CUSTOM visibility, not the flat `workspace` rule: a channel's
  // workspace_id = NULL means "personal" (owner-private), but the `workspace`
  // rule treats a NULL workspace column as a pod-wide GLOBAL (visible to
  // everyone) — which would leak every user's personal channels. The custom
  // predicate encodes the correct semantics (own / explicit-member /
  // shared-type-in-accessible-workspace).
  rule: {
    kind: "custom",
    predicate: (access) => channelVisibilityWhere(access.userId),
    // A NULL-workspace personal channel is owner-private (channelVisibilityWhere
    // owner-gates it); only shared-TYPE NULL channels go pod-wide.
    nullWorkspaceMeans: "ownerPrivate",
  },
});
registerVisibility({
  table: artifacts,
  query: () => db.query.artifacts,
  // Since 0245 `artifacts.workspace_id` is NULLABLE, so a pod-personal session
  // can record what it produced. A flat `workspace` rule reads NULL as pod-wide
  // config and would hand every user every other user's personal outputs — the
  // artifact ledger is private data, never shared substrate. Same shape as
  // `relations` above: workspace rows follow membership, NULL rows keep an owner
  // floor. NOT `workspaceOwned` (owner-only on ALL rows) — that would hide a
  // teammate's artifacts inside a shared workspace, which is a regression.
  rule: {
    kind: "custom",
    predicate: (access) =>
      ownerPrivateVisibleWhere(
        artifacts.workspaceId,
        artifacts.userId,
        access.userId,
        { lens: access.workspaceLens }
      ),
    nullWorkspaceMeans: "ownerPrivate",
  },
});

// Playbooks & Capability Substrate — all three carry a nullable workspaceId
// (NULL = pod-wide config visible to every workspace).
registerVisibility({
  table: tools,
  query: () => db.query.tools,
  rule: {
    kind: "workspace",
    workspaceColumn: tools.workspaceId,
    nullWorkspaceMeans: "podGlobalConfig",
  },
});
registerVisibility({
  table: playbooks,
  query: () => db.query.playbooks,
  rule: {
    kind: "workspace",
    workspaceColumn: playbooks.workspaceId,
    nullWorkspaceMeans: "podGlobalConfig",
    sharedAs: { type: "playbook", id: playbooks.id },
  },
});
registerVisibility({
  table: links,
  query: () => db.query.links,
  rule: {
    kind: "workspace",
    workspaceColumn: links.workspaceId,
    nullWorkspaceMeans: "podGlobalConfig",
  },
});
registerVisibility({
  table: playbookRuns,
  query: () => db.query.playbookRuns,
  rule: {
    kind: "workspace",
    workspaceColumn: playbookRuns.workspaceId,
    nullWorkspaceMeans: "podGlobalConfig",
  },
});

// SUBSTRATE config — NULL workspace = pod-wide builtin/base config that EVERY
// workspace needs (base relation types, builtin widgets), so globals stay
// visible inside a focused workspace (`includeGlobalsInLens: true`). userId here
// is creator-attribution, NOT a visibility floor.
registerVisibility({
  table: relationDefs,
  query: () => db.query.relationDefs,
  rule: {
    kind: "workspace",
    workspaceColumn: relationDefs.workspaceId,
    includeGlobalsInLens: true,
    nullWorkspaceMeans: "podGlobalConfig",
  },
});
registerVisibility({
  table: widgetDefinitions,
  query: () => db.query.widgetDefinitions,
  rule: {
    kind: "workspace",
    workspaceColumn: widgetDefinitions.workspaceId,
    includeGlobalsInLens: true,
    nullWorkspaceMeans: "podGlobalConfig",
  },
});

// Operational workspace config — but with a per-COMMAND sharing scope:
// `sharedScope='workspace'` = shared with the workspace's members (member-shared,
// focused-workspace-narrowed like other config); `sharedScope='user'` =
// creator-private (visible ONLY to `createdBy`, never to teammates who share the
// workspace). The flat `workspace` rule IGNORED `sharedScope`, so a user-private
// command LEAKED to every member of its workspace — this custom predicate ORs the
// two scopes so a private command is floored on its creator.
registerVisibility({
  table: intelligenceCommands,
  query: () => db.query.intelligenceCommands,
  rule: {
    kind: "custom",
    predicate: (access) =>
      or(
        and(
          eq(intelligenceCommands.sharedScope, "workspace"),
          workspaceLensWhere(
            intelligenceCommands.workspaceId,
            access.userId,
            access.workspaceLens
          )
        ),
        and(
          eq(intelligenceCommands.sharedScope, "user"),
          eq(intelligenceCommands.createdBy, access.userId)
        )
      ),
    // Operational config: a `sharedScope='workspace'` NULL-workspace command is
    // pod-wide (visible to members); the `sharedScope='user'` branch owner-gates
    // the private ones. Config-dominant → podGlobalConfig.
    nullWorkspaceMeans: "podGlobalConfig",
  },
});

// Renderer bindings (0243) — the ONE renderer store, three scopes in ONE table,
// discriminated by `scope_kind`. NEITHER stock rule fits, and both fail
// DANGEROUSLY rather than merely awkwardly:
//   - `workspace` reads a NULL workspace as a pod-wide GLOBAL, which would
//     publish every user's PERSONAL override (scope 'user' rows carry a NULL
//     workspace) to the whole pod.
//   - `workspaceOwned` floors EVERY row on `user_id`, which would hide the
//     pod-wide and workspace bindings from everyone but whoever created them —
//     the exact opposite failure.
// So the scopes are ORed explicitly, one branch each (four since 0487 added
// `project`), mirroring
// `intelligenceCommands` (a discriminant column selecting between an owner
// floor and a workspace lens). This is `custom`'s documented purpose — a NEW
// rule kind with exactly one consumer would be the dead abstraction
// visibility.ts warns against.
//
// KEEP IN SYNC with `ProfileResolutionService.resolveRendererBinding`
// (packages/database), which applies the same three-branch floor inside its own
// query rather than through scopedDb.
registerVisibility({
  table: rendererBindings,
  query: () => db.query.rendererBindings,
  rule: {
    kind: "custom",
    predicate: (access) =>
      and(
        // A revoked binding is a TOMBSTONE, not a delete — the row stays as
        // history and every reader must walk past it. Through the SHARED
        // predicate the resolver uses, so a scopedDb read and
        // `resolveRendererBinding` can never disagree about what is live: this
        // rule omitted it entirely, so a scopedDb read surfaced bindings the
        // user had explicitly unbound.
        activeRendererBindingWhere(),
        or(
          // Pod bindings are shared substrate — every pod member reads them.
          eq(rendererBindings.scopeKind, "pod"),
          // A personal override is owner-private, full stop.
          and(
            eq(rendererBindings.scopeKind, "user"),
            eq(rendererBindings.userId, access.userId)
          ),
          // Workspace bindings follow membership + the active lens. The DB CHECK
          // guarantees `workspace_id IS NOT NULL` on this branch, so the
          // NULL-workspace clause inside `workspaceLensWhere` can never fire
          // here and widen a workspace binding into a pod-wide one.
          and(
            eq(rendererBindings.scopeKind, "workspace"),
            workspaceLensWhere(
              rendererBindings.workspaceId,
              access.userId,
              access.workspaceLens
            )
          ),
          // A project's look (0487) is exactly as visible as its project:
          // the `projects` rule through the FK, as `project_tracks` does.
          and(
            eq(rendererBindings.scopeKind, "project"),
            inArray(
              rendererBindings.projectId,
              db
                .select({ id: projects.id })
                .from(projects)
                .where(projectVisibleWhere(access))
            )
          )
        )
      ),
    // A NULL workspace_id here is NEVER "unfiled personal data": it means the
    // row is a pod, user or project binding, and `scope_kind` says which. The pod branch
    // is shared config; the user branch is owner-floored above.
    nullWorkspaceMeans: "podGlobalConfig",
  },
});

// ── DATA tables (nullable workspace_id → pod-wide-capable) ────────────────────
// These converge on ONE resolver: the user floor is the union of pod-personal
// (NULL workspace, owner-gated), workspace-member access, and exposure
// membership; both lenses only narrow. entities/documents declare a `custom`
// rule delegating to `accessScopeWhere` (the canonical DATA-table resolver —
// the same predicate documents.list / entities' entityVisibleWhere now use), so
// a scopedDb read of either table is floored identically to the hand-rolled
// path. `relations` are shared when workspace-scoped, but a NULL-workspace edge
// stays owner-private because it has no collaborative boundary. `proposals` has NO human-
// owner column (its `createdBy` is the AGENT user id for AI-authored proposals),
// so it is not floored by one owner column; it stays on the `workspace` floor,
// the same predicate proposals.list reaches for via userVisibleWhere, which
// asks `unplacedRequestVisibleWhere` for a row in no space.

registerVisibility({
  table: entities,
  query: () => db.query.entities,
  rule: {
    kind: "custom",
    predicate: (access) =>
      accessScopeWhere({
        workspaceIdColumn: entities.workspaceId,
        entityIdColumn: entities.id,
        ownerColumn: entities.userId,
        userId: access.userId,
        workspaceLens: access.workspaceLens,
        projectLens: access.projectLens,
        exposureRelationTypes: access.exposureRelationTypes,
        // Role-as-lens (Membership → Visibility): a pod-wide entity is visible to
        // a workspace's members once it carries a facet there. `entities` only —
        // `entity_facets.entity_id` maps to `entities.id` (documents have no
        // facets, so their rule below stays owner/workspace-floored).
        facetLens: true,
      }),
    nullWorkspaceMeans: "ownerPrivate",
  },
});
// A DELETED document (`deleted_at`, the governed `document/delete` and the
// Library's trash) is on no scoped read: the ONE floor every `scopedDb`
// documents read, `loadReadableDocument` first, inherits. A restore reads
// it straight from the database, not through this floor.
const documentVisibleWhere = (access: AccessContext) =>
  and(
    isNull(documents.deletedAt),
    accessScopeWhere({
      workspaceIdColumn: documents.workspaceId,
      entityIdColumn: documents.id,
      ownerColumn: documents.userId,
      userId: access.userId,
      workspaceLens: access.workspaceLens,
      projectLens: access.projectLens,
      exposureRelationTypes: access.exposureRelationTypes,
      // A document follows its entity: the body of a pod-shared entity is
      // pod-shared too (`podSharedDocumentWhere`), and the body of an EXPOSED
      // entity is exposed too (`exposureDocumentWhere`, Sites W2). The
      // exposure branch used to test `documents.id` against exposure edges,
      // which only ever carry ENTITY ids — it matched nothing.
      documentFollowsEntity: true,
      // A session's document follows its session (decision D1) — the same
      // door rule as the `focusSessions` rule below.
      sessionRoster: access.actor === "operator",
    })
  );
registerVisibility({
  table: documents,
  query: () => db.query.documents,
  rule: {
    kind: "custom",
    predicate: documentVisibleWhere,
    nullWorkspaceMeans: "ownerPrivate",
  },
});
// The names of a document's paragraphs (0617) are as visible as the document.
// Its grant spec names the document id alone: a space or project grant reads none.
registerVisibility({
  table: documentBlockNames,
  query: () => db.query.documentBlockNames,
  rule: {
    kind: "custom",
    predicate: (access) =>
      inArray(
        documentBlockNames.documentId,
        db
          .select({ id: documents.id })
          .from(documents)
          .where(documentVisibleWhere(access))
      ),
    nullWorkspaceMeans: "ownerPrivate",
  },
});
registerVisibility({
  table: relations,
  query: () => db.query.relations,
  // Workspace relations are collaboration data, while pod-wide relations have
  // no collaborative boundary and stay private to their author. This mirrors
  // entity-facet semantics: workspace rows follow membership; NULL rows retain
  // an owner floor. A flat `workspace` rule would leak private pod-wide edges.
  rule: {
    kind: "custom",
    predicate: (access) =>
      ownerPrivateVisibleWhere(
        relations.workspaceId,
        relations.userId,
        access.userId,
        { lens: access.workspaceLens }
      ),
    nullWorkspaceMeans: "ownerPrivate",
  },
});
registerVisibility({
  table: proposals,
  query: () => db.query.proposals,
  // A NULL-workspace proposal follows `unplacedRequestVisibleWhere`, inside the
  // workspace floor. The flag below is only the closest of the named meanings.
  rule: {
    kind: "workspace",
    workspaceColumn: proposals.workspaceId,
    nullWorkspaceMeans: "podGlobalConfig",
  },
});
registerVisibility({
  table: entityFacets,
  query: () => db.query.entityFacets,
  // Facet visibility POLICY (access-layer twin of the single-lens predicate
  // in @synap/database utils/facet-visibility.ts — keep the two in sync):
  // workspace-scoped facets are shared with the workspace's members, exactly
  // like the entities they dress; pod-wide (NULL-workspace) facets carry an
  // OWNER floor so they never leak via the flat `workspace` rule. NOT
  // `workspaceOwned` (owner-only on ALL rows) — that would hide a member's
  // facets from teammates on shared entities.
  //
  // Decision B (2026-09-27): the pod-wide branch ALSO admits someone SEATED in
  // a SPACE THE FACET'S ROLE IS GRANTED TO (`podSharedFacetGrantWhere`, the ONE
  // predicate shared with facetVisibilityConditions + podSharedFacetWhere) —
  // never every pod member. Widening-only, pod-wide rows only; fail closed.
  rule: {
    kind: "custom",
    predicate: (access) =>
      ownerPrivateVisibleWhere(
        entityFacets.workspaceId,
        entityFacets.userId,
        access.userId,
        {
          lens: access.workspaceLens,
          sharedPodWide: podSharedFacetGrantWhere(access.userId),
        }
      ),
    nullWorkspaceMeans: "ownerPrivate",
  },
});

// ── USER-PRIVATE tables (per-user floor; a NULL workspace is NEVER pod-wide) ──
// These carry a NOT-NULL per-user owner and are read back only by (or on behalf
// of) that user. Their floor is `eq(userId)` — the tightest rule — matching what
// every current read hand-rolls today (verified across the routers). This is a
// FLOOR declaration, not a behaviour change: raw reads are unaffected until they
// convert to scopedDb, and a converted read floors to exactly the same rows.
//
// CROWN JEWELS — `secrets` + `apiKeys`: `user` (= `eq(userId)`) is deliberately
// the NARROWEST rule so registration can never widen a credential read. The
// broader reads that legitimately exist (secrets service-credential resolution
// by serviceId; apiKeys admin/workspace listings) run on podAdmin/workspace-gated
// or pod-internal paths and are NOT converted here — narrowing them onto this
// owner floor would break credential resolution, so they stay raw (ledgered).
registerVisibility({
  table: secrets,
  query: () => db.query.secrets,
  rule: { kind: "user", userColumn: secrets.userId },
});
registerVisibility({
  table: apiKeys,
  query: () => db.query.apiKeys,
  rule: { kind: "user", userColumn: apiKeys.userId },
});
registerVisibility({
  table: notifications,
  query: () => db.query.notifications,
  // `userId` is the RECIPIENT — a notification belongs to exactly one user.
  rule: { kind: "user", userColumn: notifications.userId },
});
registerVisibility({
  table: proposalSnoozes,
  query: () => db.query.proposalSnoozes,
  // "Later" on a request (0381): one person's own setting aside. Never read
  // for anyone else — another reader still counts the request.
  rule: { kind: "user", userColumn: proposalSnoozes.userId },
});
registerVisibility({
  table: inboxItems,
  query: () => db.query.inboxItems,
  // External items (email/calendar/slack) ingested per user; every read floors
  // by `userId` alone (the nullable workspaceId is a tag, not a read lens).
  rule: { kind: "user", userColumn: inboxItems.userId },
});
registerVisibility({
  table: messagingAccounts,
  query: () => db.query.messagingAccounts,
  // CREDENTIAL-BEARING — `metadata` jsonb carries provider tokens/scopes, so the
  // owner floor is deliberately the narrowest rule (same reasoning as apiKeys /
  // secrets above). The one read that legitimately cannot be user-scoped is the
  // INBOUND webhook lookup by (externalId, provider) — resolving the owning user
  // is its entire purpose — and it runs on raw `db`, not scopedDb
  // (routers/webhooks-inbound.ts:720), so this floor does not narrow it.
  rule: { kind: "user", userColumn: messagingAccounts.userId },
});
registerVisibility({
  table: userPreferences,
  query: () => db.query.userPreferences,
  // PK IS `userId` — one row per user, strictly private.
  rule: { kind: "user", userColumn: userPreferences.userId },
});
registerVisibility({
  table: userResourceState,
  query: () => db.query.userResourceState,
  // Composite key (userId, resourceId, resourceType); state is
  // strictly per-user. No workspace column.
  rule: { kind: "user", userColumn: userResourceState.userId },
});

// Hands-off windows (0595): the person's own, no space.
registerVisibility({
  table: handsOffWindows,
  query: () => db.query.handsOffWindows,
  rule: { kind: "user", userColumn: handsOffWindows.userId },
});

registerVisibility({
  table: libraryGroups,
  query: () => db.query.libraryGroups,
  // The Library's groups (0328) are the person's own: owner floor only. The
  // nullable workspaceId is where Build files, not a read lens.
  rule: { kind: "user", userColumn: libraryGroups.userId },
});

// ── USER-OWNED, workspace-lensed tables (owner floor AND workspace lens) ──────
// Same shape as `relations`: a NOT-NULL `userId` owner plus a nullable
// workspaceId. `workspaceOwned` keeps a NULL-workspace row OWNER-private (never
// pod-wide via the flat `workspace` rule's IS-NULL branch) while still letting a
// workspace lens narrow. Every current read floors by `eq(userId)`, so this
// declaration matches (the added membership floor only narrows, and the owner is
// always a member of any workspace they filed a row into).
registerVisibility({
  table: feeds,
  query: () => db.query.feeds,
  rule: {
    kind: "workspaceOwned",
    workspaceColumn: feeds.workspaceId,
    userColumn: feeds.userId,
    nullWorkspaceMeans: "ownerPrivate",
  },
});
registerVisibility({
  table: sourceConfigs,
  query: () => db.query.sourceConfigs,
  rule: {
    kind: "workspaceOwned",
    workspaceColumn: sourceConfigs.workspaceId,
    userColumn: sourceConfigs.userId,
    nullWorkspaceMeans: "ownerPrivate",
  },
});
registerVisibility({
  table: sourceSubscriptions,
  query: () => db.query.sourceSubscriptions,
  rule: {
    kind: "workspaceOwned",
    workspaceColumn: sourceSubscriptions.workspaceId,
    userColumn: sourceSubscriptions.userId,
    nullWorkspaceMeans: "ownerPrivate",
  },
});
// A Wait (0499, Waits plan W1) is its OWNER's: what it waits on is read under
// that person's facts, and its effect acts for them. A NULL workspace stays
// owner-private. Every write goes through `waits-service` (@synap/database).
registerVisibility({
  table: waits,
  query: () => db.query.waits,
  rule: {
    kind: "workspaceOwned",
    workspaceColumn: waits.workspaceId,
    userColumn: waits.userId,
    nullWorkspaceMeans: "ownerPrivate",
  },
});
// An owed event (0502, durable-events plan E2) is its PERSON's: the fact's
// events row has the same owner. A NULL workspace stays owner-private. Every
// write goes through `oweEvent` (@synap/events) and the outbox engine.
registerVisibility({
  table: eventOutbox,
  query: () => db.query.eventOutbox,
  rule: {
    kind: "workspaceOwned",
    workspaceColumn: eventOutbox.workspaceId,
    userColumn: eventOutbox.userId,
    nullWorkspaceMeans: "ownerPrivate",
  },
});
// An inbound webhook delivery (0372) is the subscription OWNER's: its body is
// what an outside service sent to that person's source, so the floor is the
// owner alone, whatever space the source fires into (the same floor as the
// subscription's own secret).
registerVisibility({
  table: inboundDeliveries,
  query: () => db.query.inboundDeliveries,
  rule: { kind: "user", userColumn: inboundDeliveries.userId },
});
// A box run (0356) is its REQUESTER's: the script, its parameters and its
// evidence. A NULL workspace is a pod-wide run that stays owner-private. The
// computer that leases it never reads through here — the lease routes floor on
// the computer's own person (services/box-runs).
registerVisibility({
  table: boxRuns,
  query: () => db.query.boxRuns,
  rule: {
    kind: "workspaceOwned",
    workspaceColumn: boxRuns.workspaceId,
    userColumn: boxRuns.userId,
    nullWorkspaceMeans: "ownerPrivate",
  },
});
// An installation (0409) is its OWNER's: what runs on their computer, its
// bindings (the URLs it is reachable at) and its host jobs, within the
// workspace lens; a NULL workspace stays owner-private, as a box run. The
// computer never reads through here: the host-job routes floor on the
// computer itself (`machine_user_id`) and its own person.
registerVisibility({
  table: installations,
  query: () => db.query.installations,
  rule: {
    kind: "workspaceOwned",
    workspaceColumn: installations.workspaceId,
    userColumn: installations.userId,
    nullWorkspaceMeans: "ownerPrivate",
  },
});
// Two shapes on one table (0426): an installation's binding is the OWNER's
// within the workspace lens (as installations); a space's need binding (no
// installation, founder decision D3: filled once per space, shared by its
// members) follows the space's membership, never the person who set it. The
// `installation_bindings_scope_check` CHECK guarantees a space binding has a
// workspace, so the NULL-workspace branch only ever sees installation rows.
registerVisibility({
  table: installationBindings,
  query: () => db.query.installationBindings,
  rule: {
    kind: "custom",
    predicate: (access) =>
      or(
        and(
          isNotNull(installationBindings.installationId),
          eq(installationBindings.userId, access.userId),
          workspaceLensWhere(
            installationBindings.workspaceId,
            access.userId,
            access.workspaceLens
          )
        ),
        and(
          isNull(installationBindings.installationId),
          isNotNull(installationBindings.workspaceId),
          workspaceLensWhere(
            installationBindings.workspaceId,
            access.userId,
            access.workspaceLens
          )
        )
      ),
    nullWorkspaceMeans: "ownerPrivate",
  },
});
registerVisibility({
  table: hostJobs,
  query: () => db.query.hostJobs,
  rule: {
    kind: "workspaceOwned",
    workspaceColumn: hostJobs.workspaceId,
    userColumn: hostJobs.userId,
    nullWorkspaceMeans: "ownerPrivate",
  },
});
// A device (0461) is its OWNER's, within the
// workspace lens (as an installation), AND a device marked `shared` that is
// filed in a space is read by that space's members too ("a person sees their
// own and the shared devices"). A NULL workspace stays owner-private: a
// shared device that is in no space is still only its owner's. The computer
// itself never reads through here: its report door floors on its own key.
registerVisibility({
  table: devices,
  query: () => db.query.devices,
  rule: {
    kind: "custom",
    predicate: (access) =>
      or(
        and(
          eq(devices.ownerUserId, access.userId),
          workspaceLensWhere(
            devices.workspaceId,
            access.userId,
            access.workspaceLens
          )
        ),
        and(
          eq(devices.belongsTo, "shared"),
          isNotNull(devices.workspaceId),
          workspaceLensWhere(
            devices.workspaceId,
            access.userId,
            access.workspaceLens
          )
        )
      ),
    nullWorkspaceMeans: "ownerPrivate",
  },
});
// A focus session is one person's goal-bound work room, READABLE by its owner
// and by the HUMAN roster of its own minted room (founder decision C,
// 2026-09-25) — `sessionReadableWhere`, the one predicate every session read
// uses (access/session-visibility.ts). Until then it was `workspaceOwned`
// (owner-only). The roster branch is for HUMAN doors: an agent actor reads
// owner-only (v1). Writes are NOT governed by this rule: they keep the owner floor.
// A NULL workspace here is a PERSONAL session, never pod-wide: the predicate
// has no workspace-broadcast branch at all.
registerVisibility({
  table: focusSessions,
  query: () => db.query.focusSessions,
  rule: {
    kind: "custom",
    // AND the workspace lens floor on every row — exactly what `workspaceOwned`
    // applied to the owner before, so an owner's own rows read as they did.
    predicate: (access) =>
      and(
        sessionReadableWhere({
          userId: access.userId,
          lens: access.workspaceLens,
          roster: access.actor === "operator",
        }),
        workspaceLensWhere(
          focusSessions.workspaceId,
          access.userId,
          access.workspaceLens
        )
      ),
    nullWorkspaceMeans: "ownerPrivate",
  },
});
// A session's evaluations are exactly as visible as the session they grade —
// the same predicate through the parent row, not a looser one.
registerVisibility({
  table: sessionEvaluations,
  query: () => db.query.sessionEvaluations,
  rule: {
    kind: "custom",
    predicate: (access) =>
      sessionEvaluationReadableWhere({
        userId: access.userId,
        lens: access.workspaceLens,
        roster: access.actor === "operator",
      }),
    nullWorkspaceMeans: "ownerPrivate",
  },
});
// A session's runners (0342) — who holds its change-feed wait — are exactly as
// visible as the session they attach to, through the parent row.
registerVisibility({
  table: sessionRunners,
  query: () => db.query.sessionRunners,
  rule: {
    kind: "custom",
    predicate: (access) =>
      sessionRunnerReadableWhere({
        userId: access.userId,
        lens: access.workspaceLens,
        roster: access.actor === "operator",
      }),
    nullWorkspaceMeans: "ownerPrivate",
  },
});
// `projects` and `views` were ownerPrivate BY BEHAVIOUR long before they were
// DECLARED: both carry a nullable `workspace_id` and a NOT NULL `user_id`, and
// every read hand-inlined the owner-gate (routers/projects.ts, routers/views.ts,
// the Hub REST project doors, discover, the MCP workspace handler…). An
// UNDECLARED table is not a safe table — `hydrationScopeWhere` in the object
// graph had to reason about them from the routers' shape, and `resolveByName`
// got it wrong and leaked their NAMES pod-wide. Declaring them states the
// semantics once.
//
// NOT `workspaceOwned` (which floors `eq(userId)` on ALL rows) — that would hide
// a teammate's project/view inside a SHARED workspace, a regression. Same shape
// as `relations` / `artifacts` above: workspace rows follow membership, NULL
// rows keep an owner floor.
registerVisibility({
  table: projects,
  query: () => db.query.projects,
  rule: {
    kind: "custom",
    predicate: (access) => projectVisibleWhere(access),
    nullWorkspaceMeans: "ownerPrivate",
  },
});
// A TRACK (0272) is exactly as visible as its PARENT PROJECT — never more,
// never less. It carries no workspace of its own (it would be a second,
// driftable copy of the project's), so the rule is the project predicate
// applied through the FK. `user_id` on a track is attribution (who started
// it), NOT a floor: a teammate who can see a shared project sees its tracks.
registerVisibility({
  table: projectTracks,
  query: () => db.query.projectTracks,
  rule: {
    kind: "custom",
    predicate: (access) =>
      inArray(
        projectTracks.projectId,
        db
          .select({ id: projects.id })
          .from(projects)
          .where(projectVisibleWhere(access))
      ),
    nullWorkspaceMeans: "ownerPrivate",
  },
});
// WHO IS ON A GOAL (0348) — exactly as visible as the goal (the track), so
// as its project. Being a participant grants NO read (D5-A): an agent reads a
// goal only as the person it acts for, a person through the project's floor.
// The goal's OWNER and JUDGE seats do grant one read (D-6, founder,
// 2026-10-26): what backs each criterion — the claim's run title, evidence,
// note and measured value — which is otherwise as private as the run
// (`sessionReadableWhere`). Everyone else who sees the goal reads the mark
// alone, with `evidenceWithheld: true`. A key reads it as its person, within
// its grant (`session`). Applied in `loadTrackGoalFacts` (goal-content.ts).
registerVisibility({
  table: trackParticipants,
  query: () => db.query.trackParticipants,
  rule: {
    kind: "custom",
    predicate: (access) =>
      inArray(
        trackParticipants.trackId,
        db
          .select({ id: projectTracks.id })
          .from(projectTracks)
          .where(
            inArray(
              projectTracks.projectId,
              db
                .select({ id: projects.id })
                .from(projects)
                .where(projectVisibleWhere(access))
            )
          )
      ),
    nullWorkspaceMeans: "ownerPrivate",
  },
});
// Views add a third, MEMBER branch (Sites W2): a view explicitly EXPOSED to a
// project (`exposed_at` set) is readable by that project's members. The one
// predicate lives in utils/view-visibility.ts, shared with the view doors.
registerVisibility({
  table: views,
  query: () => db.query.views,
  rule: {
    kind: "custom",
    predicate: (access) =>
      viewReadableWhere(access.userId, access.workspaceLens),
    nullWorkspaceMeans: "ownerPrivate",
  },
});
// `resource_shares` (link + publication rows, 0276) — who a record is shared
// WITH is itself data: workspace rows follow membership (narrowed by the lens),
// a pod-wide (NULL-workspace) row is private to its creator. Same shape as
// `relations`. No public door reads through this rule: link redemption and the
// public projection use an indexed hash lookup in a service (Sites W2 S3).
registerVisibility({
  table: resourceShares,
  query: () => db.query.resourceShares,
  rule: {
    kind: "custom",
    predicate: (access) =>
      or(
        and(
          isNotNull(resourceShares.workspaceId),
          workspaceLensWhere(
            resourceShares.workspaceId,
            access.userId,
            access.workspaceLens
          )
        ),
        and(
          isNull(resourceShares.workspaceId),
          eq(resourceShares.createdBy, access.userId)
        )
      ),
    nullWorkspaceMeans: "ownerPrivate",
  },
});
// The `events` log: a workspace event follows workspace visibility, a
// NULL-workspace event is its owner's, and a session's events follow the
// session (D1). One predicate, `eventVisibleWhere` (access/event-visibility.ts),
// shared with the raw-SQL event doors, which pass it to
// `EventRepository.searchEvents/countEvents` as `visibleWhere`. There is no
// admin branch: owning a workspace grants that workspace's events only.
registerVisibility({
  table: events,
  query: () => db.query.events,
  rule: {
    kind: "custom",
    predicate: (access) =>
      eventVisibleWhere({
        userId: access.userId,
        roster: access.actor === "operator",
        lens: access.workspaceLens,
      }),
    nullWorkspaceMeans: "ownerPrivate",
  },
});
// Code-host landings (0574): where one person's GitHub installation brings
// its facts. The person's own (`userId`), and only while they can still see
// the space: a landing in a space they left reads as none, so the GitHub
// account page asks again. Written only by `setCodeHostLanding`.
registerVisibility({
  table: codeHostLandings,
  query: () => db.query.codeHostLandings,
  rule: {
    kind: "workspaceOwned",
    workspaceColumn: codeHostLandings.workspaceId,
    userColumn: codeHostLandings.userId,
    nullWorkspaceMeans: "ownerPrivate",
  },
});
registerVisibility({
  table: agentConfigs,
  query: () => db.query.agentConfigs,
  // Config keyed on (userId, workspaceId, agentType). The workspace is part of
  // the KEY; the owner floor is `userId`. Reads floor by `eq(userId)` (+ the key
  // workspace), which `workspaceOwned` reproduces.
  rule: {
    kind: "workspaceOwned",
    workspaceColumn: agentConfigs.workspaceId,
    userColumn: agentConfigs.userId,
    nullWorkspaceMeans: "ownerPrivate",
  },
});

// A personality (0471, design 880e6ec7) is a pod-wide row every person may
// wear, or a person's own. No workspace column: a personality is not filed in
// a space. ONE predicate, `personalityVisibleWhere`, shared with the chat-turn
// resolver (access/personality-visibility.ts).
registerVisibility({
  table: personalities,
  query: () => db.query.personalities,
  rule: {
    kind: "custom",
    predicate: (access) => personalityVisibleWhere(access.userId),
  },
});

// NOTE: entityTemplates (bespoke userVisibleWhere in templates.list — its
// conditional includePublic semantics don't match a uniform rule) and `profiles`
// (a 4-way scope enum + grant-table EXISTS, still read through
// ProfileRepository.getAccessibleProfiles, NOT scopedDb) are intentionally NOT
// registered yet — see the `custom`-rule note in visibility.ts. Register
// `profiles` only once its reads actually flow through scopedDb, with a
// predicate co-located with its repo.
