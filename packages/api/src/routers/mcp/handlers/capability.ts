/**
 * MCP tool handlers — capability domain.
 *
 * Split out of `adapter.ts`'s single switch (router-decomposition Wave 7).
 * Each export is a `Partial<Record<toolName, handler>>` merged into the
 * combined dispatch map in `adapter.ts`. Behavior is byte-identical to the
 * original `case` blocks — only the wrapping (switch case → object entry,
 * captured locals → `ctx` fields) changed.
 */

import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { canRead, userPrincipal } from "../../../access/door.js";
import { skillsRouter as regularSkillsRouter } from "../../skills.js";
import { createHubProtocolCallerContext } from "../../hub-protocol/utils.js";
import { toAutomationDigest, AUTOMATIONS_DIGEST_NOTE } from "./read-lean.js";
import {
  repeatedBaseSegmentWarning,
  validateCreateVerbInput,
  createdVerbMetadata,
} from "../validate-create-verb.js";
import {
  wireCreatedVerb,
  parentToolWhere,
  parentToolMissingMessage,
  buildProviderVerbSpec,
} from "../../../services/capabilities/create-declarative-verb.js";
import {
  db,
  tools as toolsTable,
  ProfileResolutionService,
  ownerAndActor,
} from "@synap/database";
import { defineProfile } from "../../hub-protocol/define-profile.js";
import { proposePropertyDefRetire } from "../../../services/pod-hygiene/retire-property-def.js";
import { proposeKindLifecycle } from "../../../services/lifecycle/declare-kind-lifecycle.js";
import { proposeLifecycleOptionsChange } from "../../../services/lifecycle/change-lifecycle-options.js";
import {
  ok,
  withNextSurface,
  NEXT_SURFACE,
  requireScope,
  readReasoning,
  type McpHandlerMap,
  pageLimit,
  pageOffset,
  AUTOMATIONS_PAGE_DEFAULT,
  CAPABILITIES_PAGE_DEFAULT,
} from "./shared.js";
import { AccessContext, scopedDb } from "../../../access/index.js";
import {
  playbooksUsingTool,
  toolsNamed,
} from "../../../services/playbooks/playbooks-using-tool.js";

/** `playbooksUsingThis` on a reply about a tool; absent when there is none. */
async function usingThis(p: Parameters<typeof playbooksUsingTool>[0]) {
  const using = await playbooksUsingTool(p);
  return using ? { playbooksUsingThis: using } : {};
}

export const capabilityHandlers = {
  // Governed FIELD retirement — the same door as capability verb
  // `property_def.propose_retire` / tRPC `propertyDefs.proposeRetire`: always
  // a pending proposal, or a refusal while the field holds values.
  synap_retire_field: async (ctx) => {
    const { toolName, args, userId, apiKeyScopes, agentUserId } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    const { propertyDefId } = args;
    // The input takes "": an empty id is refused here.
    if (!propertyDefId) {
      return ok({ error: "propertyDefId is required" });
    }
    return ok(
      await proposePropertyDefRetire({
        userId,
        propertyDefId,
        agentUserId: agentUserId ?? null,
        reason: readReasoning(args),
      })
    );
  },
  // Governed LIFECYCLE declaration on an existing kind
  // (`services/lifecycle/declare-kind-lifecycle.ts`): always a pending
  // proposal, or a refusal with every reason. Like synap_retire_field and
  // synap_change_kind_scope it has no Hub REST twin yet.
  synap_declare_lifecycle: async (ctx) => {
    const { toolName, args, userId, apiKeyScopes, agentUserId } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    const { profileId } = args;
    // The input takes "": an empty id is refused here.
    if (!profileId) {
      return ok({ error: "profileId is required" });
    }
    return ok(
      await proposeKindLifecycle({
        userId,
        agentUserId: agentUserId ?? null,
        input: {
          profileId,
          property: args.property,
          options: args.options,
          initialStatus: args.initialStatus,
        },
        reason: readReasoning(args),
      })
    );
  },
  // Relabel, reorder or retire a kind's lifecycle options
  // (`services/lifecycle/change-lifecycle-options.ts`, fd146324): the person's
  // lifecycle door (tRPC `propertyDefs.changeLifecycleOptions`) filed as an
  // always-pending proposal, or a refusal in that door's own words.
  synap_change_lifecycle_options: async (ctx) => {
    const { toolName, args, userId, apiKeyScopes, agentUserId } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    const { profileId } = args;
    // The input takes "": an empty id is refused here.
    if (!profileId) {
      return ok({ error: "profileId is required" });
    }
    const lifecycle = await new ProfileResolutionService(
      db
    ).getEffectiveLifecycle(profileId);
    if (!lifecycle) {
      return ok({
        status: "refused",
        reasons: [
          "This kind declares no lifecycle: declare one with synap_declare_lifecycle.",
        ],
      });
    }
    const { remap } = args;
    return ok(
      await proposeLifecycleOptionsChange({
        userId,
        agentUserId: agentUserId ?? null,
        input: {
          propertyDefId: lifecycle.propertyDefId,
          // A kept key starts from its stored option: a field the caller
          // leaves out (a category, a wait, a date binding) keeps its value
          // instead of being dropped by a relabel.
          options: args.options.map((o) => {
            const stored = lifecycle.options.find((s) => s.key === o.key);
            return stored ? { ...stored, ...o } : o;
          }),
          ...(remap ? { remap } : {}),
        },
        reason: readReasoning(args),
      })
    );
  },
  synap_define_role: async (ctx) => {
    const {
      toolName,
      args,
      userId,
      apiKeyScopes,
      agentUserId,
      caller,
      requestedWorkspaceId,
    } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    // The shared define door (`hub-protocol/define-profile.ts`) — the same one
    // Hub REST `POST /profiles` calls. `properties` on this tool are DEFAULT
    // VALUES; the applicableKinds default lives in the door.
    const outcome = await defineProfile(
      caller,
      {
        userId,
        // Confined workspace (service-key clamp) — not the raw model-supplied id.
        workspaceId: requestedWorkspaceId as string,
        slug: args.slug,
        displayName: args.displayName,
        profileKind: "role",
        ...(args.applicableKinds
          ? { applicableKinds: args.applicableKinds }
          : {}),
        ...(args.roleCategory !== undefined
          ? { roleCategory: args.roleCategory }
          : {}),
        ...(args.icon !== undefined ? { icon: args.icon } : {}),
        ...(args.description !== undefined
          ? { description: args.description }
          : {}),
        ...(args.properties ? { defaultValues: args.properties } : {}),
        // The AGENT's own words win over the machine string — the hard-coded
        // fallback stays only for a caller that supplied none.
        reasoning:
          readReasoning(args) ?? "Role type defined via MCP synap_define_role",
        ...(agentUserId ? { agentUserId } : {}),
      },
      { door: "synap_define_role", fieldsParam: "fields" }
    );
    return ok(outcome.ok ? outcome.result : { error: outcome.error });
  },
  /**
   * A relation type in an EXISTING space. The same governed door as Hub REST
   * `POST /relation-defs` (`relationDefs.create`: audit, then
   * `checkPermissionOrPropose` on `relation_def/create`); nothing is written
   * here. A plan that makes a NEW space declares its types on the step.
   */
  synap_define_relation: async (ctx) => {
    const {
      toolName,
      args,
      userId,
      apiKeyScopes,
      caller,
      requestedWorkspaceId,
    } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    const workspaceId = requestedWorkspaceId ?? args.workspaceId;
    if (!workspaceId || workspaceId.trim() === "") {
      return ok({
        error: "workspaceId (the space that owns the type) is required",
      });
    }
    if (!/^[a-z][a-z0-9_]*$/.test(args.slug)) {
      return ok({
        status: "invalid",
        error: `slug "${args.slug}" must be lowercase letters, digits and underscores, starting with a letter (e.g. supports, same_as).`,
      });
    }
    if (args.displayName.trim() === "") {
      return ok({ status: "invalid", error: "displayName cannot be blank." });
    }
    try {
      const result = await caller.relationDefs.create({
        userId,
        workspaceId,
        slug: args.slug,
        displayName: args.displayName,
        ...(args.description !== undefined
          ? { description: args.description }
          : {}),
        ...(args.isDirectional !== undefined
          ? { isDirectional: args.isDirectional }
          : {}),
        ...(args.inverseLabel
          ? { uiHints: { inverseLabel: args.inverseLabel } }
          : {}),
      });
      return ok(result);
    } catch (err) {
      if (err instanceof TRPCError && err.code === "BAD_REQUEST") {
        return ok({ status: "invalid", error: err.message });
      }
      throw err;
    }
  },
  synap_define_kind: async (ctx) => {
    const {
      toolName,
      args,
      userId,
      apiKeyScopes,
      agentUserId,
      caller,
      requestedWorkspaceId,
    } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    // Agents name a parent by SLUG, never a UUID. Resolve it the same way IS
    // `create_profile` does (listProfiles → find slug) before the define door
    // sees an id.
    let parentProfileId: string | undefined;
    // The input takes blanks: a blank slug names no parent.
    const parentSlug = args.parentProfileSlug?.trim() ?? "";
    if (parentSlug) {
      const listed = (await caller.profiles.listProfiles({
        userId,
        workspaceId: requestedWorkspaceId as string | undefined,
        profileSlugs: [parentSlug],
      })) as { profiles?: Array<{ id: string; slug: string }> };
      const parent = (listed.profiles ?? []).find((p) => p.slug === parentSlug);
      if (!parent) {
        return ok({
          error: `Parent profile "${parentSlug}" not found. Use synap_list_profiles to see available profiles.`,
        });
      }
      parentProfileId = parent.id;
    }
    // The shared define door — `properties` on THIS tool are FIELD DEFS (on
    // synap_define_role they are default values). The door fails loudly on the
    // role-shaped object instead of silently dropping the caller's fields.
    const outcome = await defineProfile(
      caller,
      {
        userId,
        // Confined workspace (service-key clamp) — not the raw model-supplied id.
        workspaceId: requestedWorkspaceId as string,
        slug: args.slug,
        displayName: args.displayName,
        profileKind: "kind",
        ...(args.icon !== undefined ? { icon: args.icon } : {}),
        ...(args.description !== undefined
          ? { description: args.description }
          : {}),
        ...(args.defaultValues ? { defaultValues: args.defaultValues } : {}),
        ...(args.entityScope ? { entityScope: args.entityScope } : {}),
        ...(parentProfileId ? { parentProfileId } : {}),
        ...(args.properties !== undefined ? { fields: args.properties } : {}),
        reasoning:
          readReasoning(args) ??
          "Entity kind defined via MCP synap_define_kind",
        ...(agentUserId ? { agentUserId } : {}),
      },
      { door: "synap_define_kind", fieldsParam: "properties" }
    );
    return ok(
      outcome.ok
        ? withNextSurface(outcome.result, NEXT_SURFACE.defineKind)
        : { error: outcome.error }
    );
  },
  synap_governance: async (ctx) => {
    const { toolName, args, userId, apiKeyScopes, agentUserId } = ctx;
    requireScope(apiKeyScopes, "mcp.read", toolName);
    const wsId = args.workspaceId;
    // Read floor: getEffectiveGovernance reads ANY workspace's policy by
    // id, so gate on the caller reading that space (the access door) (a bound service key
    // is already clamped upstream; this closes the read for ordinary keys too).
    if (wsId && !(await canRead(userPrincipal(userId), { workspace: wsId }))) {
      return ok({ error: `Forbidden: no access to workspace ${wsId}` });
    }
    const {
      getEffectiveGovernance,
      countPendingAgentProposals,
      agentProposalCap,
    } = await import("../../../utils/permission-check.js");
    const { countPendingProposals } =
      await import("../../../services/proposals/proposals-service.js");
    // An agent asking reads its OWN lens (its rules, flags, space, computer):
    // the answer to "will MY write propose?".
    const policy = await getEffectiveGovernance(wsId, { agentUserId, userId });
    const pendingCount = await countPendingProposals(wsId);

    // THE CALLER'S OWN BUDGET. The workspace policy above answers "will my
    // write propose?"; it never answered "can I propose AT ALL right now?" —
    // so an agent refused by the F2 pending-proposal cap had no read that
    // would even name the limit it hit, and reported it as an unconfigurable
    // runtime constant. Reported here (READ-ONLY — nothing is filed by this
    // tool) using the SAME two helpers the cap enforces with, never a
    // re-derivation, so this posture and the refusal can never disagree.
    // Absent for a human key: the cap is per-agent and never applies to one.
    let agentBudget: Record<string, unknown> | undefined;
    if (agentUserId) {
      const [agentPending, cap] = await Promise.all([
        countPendingAgentProposals(agentUserId),
        agentProposalCap(agentUserId),
      ]);
      const blocked = agentPending >= cap;
      // The open cap-raise request, if one is already waiting for the owner —
      // read through the filer's OWN dedup lookup so this link and the one the
      // refusal hands back are the same row. Never files: `probe` is read-only.
      let pendingRaise: { proposalId: string; reviewUrl: string } | undefined;
      if (blocked) {
        try {
          const { findOpenRaiseProposalCapRequest } =
            await import("../../../services/proposals/recommend-raise-proposal-cap.js");
          const { openLink } = await import("../../../utils/deep-links.js");
          const openId = await findOpenRaiseProposalCapRequest(agentUserId);
          if (openId) {
            pendingRaise = { proposalId: openId, reviewUrl: openLink(openId) };
          }
        } catch {
          // A failed lookup must not blank the cap numbers above — it is
          // reported as "no link known", not as "no cap".
        }
      }
      agentBudget = {
        agentUserId,
        pendingProposalCap: cap,
        pendingProposals: agentPending,
        blocked,
        ...(pendingRaise ? { pendingCapRaise: pendingRaise } : {}),
        remedy: blocked
          ? pendingRaise
            ? `Blocked: ${agentPending} of ${cap} pending. A request to raise this limit is already waiting for your owner's review (${pendingRaise.reviewUrl}). Until it is approved, ask for pending proposals to be reviewed or cleared — each resolved proposal frees one slot.`
            : `Blocked: ${agentPending} of ${cap} pending. Your next write will be refused and will file a request to raise this limit for your owner to review. Reviewing or clearing pending proposals also frees a slot immediately.`
          : `${agentPending} of ${cap} pending proposals used. Writes still propose normally; at ${cap} they are refused until proposals are reviewed or the limit is raised.`,
      };
    }

    return ok({
      ...policy,
      pendingProposals: pendingCount,
      ...(agentBudget ? { agentBudget } : {}),
    });
  },
  synap_list_capabilities: async (ctx) => {
    const { toolName, args, userId, apiKeyScopes, agentUserId } = ctx;
    requireScope(apiKeyScopes, "mcp.read", toolName);
    // OPTIONAL — absent means the POD lens, which is what "what can this pod
    // do?" almost always means. It is a LENS here, never an authorization: no
    // access check gates it, and `listCapabilities` already reads a null
    // workspace as pod altitude. Typed honestly rather than cast to `string`,
    // so nothing downstream assumes it is present.
    // `null`, not `undefined`: the registry's lens parameter spells "pod
    // altitude" as null, and every consumer below takes `string | null`.
    // The input takes blanks: a blank id is the pod lens.
    const wsId = args.workspaceId?.trim() ? args.workspaceId : null;
    // READ FLOOR — a lens still has to be a space you read (the access door).
    // `listCapabilities`' own contract says a non-null workspaceId is "a LENS,
    // not an authorization" (`capability-registry.ts:78`), and its tools
    // predicate is `isNull(workspaceId) OR eq(workspaceId, …)` with NO
    // membership check. So the CALLER must supply the floor, exactly as the
    // sibling handler above does. Without it, passing a workspace id you
    // cannot read enumerates that workspace's tool rows and verb labels.
    // (The skills arm is owner-floored downstream; tools/commands are not.)
    if (wsId && !(await canRead(userPrincipal(userId), { workspace: wsId }))) {
      return ok({ error: `Forbidden: no access to workspace ${wsId}` });
    }
    // The inputs take blanks: a blank query or container is not given.
    const query = args.query?.trim() ? args.query : undefined;
    const { kind, limit } = args;
    const offset = pageOffset(args.offset);
    const containerId = args.containerId?.trim() || undefined;

    // ── INTENT LOOKUP (the reverse index) ─────────────────────────────────
    // "Which installed capability can send a message?" answered WITHOUT the
    // caller knowing the vendor. Routing only: it returns CONCRETE verb ids,
    // which `synap_run_capability` then governs exactly as before.
    if (args.intent !== undefined) {
      const { intentError, isKnownIntent } =
        await import("../../../services/capabilities/intent-registry.js");
      const { intent } = args;
      if (!(await isKnownIntent(intent))) {
        return ok({ error: intentError(args.intent) });
      }
      const { capabilitiesByIntent } =
        await import("../../../services/capabilities/capability-intent-index.js");
      const matches = await capabilitiesByIntent(
        { workspaceId: wsId, userId },
        intent
      );
      return ok({
        ...(await usingThis({ userId, agentUserId, tools: [intent] })),
        intent: args.intent,
        matches,
        // Empty is a real answer, not silence — say so, the same way the
        // zero-hit rescue below refuses to hand back a bare [].
        ...(matches.length === 0
          ? {
              note:
                `No visible capability declares the intent "${args.intent}". Not every installed ` +
                `verb declares one yet — call synap_list_capabilities without \`intent\` to scan the full catalog ` +
                `before concluding the pod cannot do this.`,
            }
          : {}),
      });
    }
    const { listCapabilities, sectionCapabilities, DEFAULT_QUERY_LIMIT } =
      await import("../../../services/capabilities/capability-registry.js");
    // `limit: null` — never slice the RAW flat list here when a `query` is
    // set. This result is handed to `sectionCapabilities` below, which
    // dedupes (a provider installed twice, N backing-skill copies of one
    // verb); slicing before that fold could push a genuine match out of the
    // window behind duplicate rows of something else, so an agent could
    // conclude a capability does not exist when it does. Cap AFTER dedup
    // instead (see the `sections =` cap below). Same fix as the tRPC
    // `capabilities.sections` door (`routers/capabilities.ts`).
    let capabilities = await listCapabilities(
      { workspaceId: wsId, userId },
      query || kind || limit !== undefined
        ? {
            query,
            kind: kind as never,
            // Always `null` here — whatever cap applies (the caller's
            // explicit `limit`, or the `DEFAULT_QUERY_LIMIT` fallback) is
            // applied post-dedup below, never by slicing this raw list.
            limit: null,
          }
        : undefined
    );

    // ── ZERO-HIT RESCUE ───────────────────────────────────────────────────
    // `query` ranks by `rankByTerms` (utils/term-match.ts): word matching with
    // simple stemming, not semantic (capability-registry.ts). So a
    // semantically CORRECT query sharing no word stem with any capability —
    // "look things up online" for web search — returns the EMPTY SET even when
    // a matching capability is installed and enabled.
    //
    // Returning a bare [] hands the agent positive evidence of ABSENCE, and a
    // well-behaved agent then truthfully tells the user the pod cannot do the
    // thing it can in fact do. That is exactly how an installed, working
    // ExaSearch was reported as "not accessible" (2026-07-24).
    //
    // So: never answer a search with silence. Fall back to the unfiltered
    // catalog and SAY that the query matched nothing, so the model can scan
    // what actually exists instead of concluding the pod is incapable.
    let zeroHitNote: string | undefined;
    if (query && capabilities.length === 0) {
      capabilities = await listCapabilities(
        { workspaceId: wsId, userId },
        // Drop `query` (that's what matched nothing) but keep the kind filter
        // if the caller set one — they asked for a category, not this string.
        // `limit: null` for the same reason as the primary fetch above — an
        // explicit caller `limit` is still applied, but post-dedup below.
        kind || limit !== undefined
          ? { kind: kind as never, limit: null }
          : undefined
      );
      zeroHitNote =
        `No capability name, verb label or description matched any word of "${query}" ` +
        `(word matching with simple stemming, not semantic). That is NOT proof the pod cannot do this — ` +
        `the full list below is what IS available; scan it before concluding anything is impossible. ` +
        `If nothing fits, search the marketplace with the market.search capability.`;
    }

    // ── ONE PACK (`containerId`) / SYNAP CORE AS ONE LINE ─────────────────
    // Synap Core's ~33 first-party verbs are standalone skills, so the default
    // view listed each as its own `skills` row and buried the connectors. By
    // DEFAULT they fold into ONE `builtInPack` summary (counted by the same
    // `sectionCapabilities` fold); an explicit ask — `containerId`, `query`, or
    // `kind` — is the caller taking responsibility for the rows, as above.
    let containerNote: string | undefined;
    if (containerId) {
      capabilities = capabilities.filter((c) => c.containerId === containerId);
      if (capabilities.length === 0) {
        containerNote = `No visible capability belongs to container ${containerId}${query ? ` and matches "${query}"` : ""}. Call without containerId to see every pack.`;
      }
    }
    let builtInPack:
      | { containerId: string; name: string; verbCount: number; note: string }
      | undefined;
    if (!containerId && !query && !kind) {
      const { SYNAP_CORE_DEFINITION } =
        await import("../../../services/capabilities/ensure-synap-core.js");
      const coreRows = capabilities.filter(
        (c) => !!c.containerId && c.containerName === SYNAP_CORE_DEFINITION.name
      );
      const coreId = coreRows[0]?.containerId;
      if (coreId) {
        const core = sectionCapabilities(coreRows);
        capabilities = capabilities.filter((c) => !coreRows.includes(c));
        builtInPack = {
          containerId: coreId,
          name: SYNAP_CORE_DEFINITION.name,
          verbCount:
            core.skills.length +
            core.integrations.reduce((n, i) => n + i.verbs.length, 0),
          note: `Synap's own first-party verbs (channels, entities, documents, feed, AI…), runnable with synap_run_capability. Call synap_list_capabilities again with containerId:"${coreId}" to list them.`,
        };
      }
    }

    // Agent-facing view: real, distinct, runnable capabilities grouped by
    // type with each integration's verbs nested — NOT the flat management dump
    // (which buries the ~20 real actions under 90+ built-in MCP tools + 100+
    // teaching docs + duplicate rows). See `sectionCapabilities`.
    //
    // Cap AFTER dedup, over distinct rows — the fix, mirrors the tRPC
    // `capabilities.sections` door. An explicit caller `limit` always wins;
    // otherwise fall back to `DEFAULT_QUERY_LIMIT`, but ONLY on the primary
    // query-hit path (`query && !zeroHitNote`) — the zero-hit rescue's whole
    // point is showing the agent the FULL catalog ("scan it before
    // concluding anything is impossible", above), so it must stay unbounded.
    //
    // ONE DELIBERATE DIVERGENCE from the tRPC door: this adapter never
    // forwards `sections.builtins` (see the comment on `excluded` below —
    // over MCP a built-in is already a native tool, so listing it again here
    // is a weaker duplicate). The comment right above already names built-ins
    // as the noise that buries "the ~20 real actions" — so letting them
    // compete for the SAME ranked budget as integrations/skills/commands
    // would starve the only rows this door actually returns, for a section
    // it never shows. Rank/cap the FORWARDED kinds only; builtins (and the
    // `excluded` counts) are read from a second, unbounded fold of the exact
    // same `capabilities` list — same fold, same dedupe rule, just not
    // competing for the same slice budget.
    //
    // ── AN EXPLICIT `kind` ASK OVERRIDES THE DEFAULT FOLD ─────────────────
    // Everything above is about the DEFAULT view, and it stays. But the fold
    // was applied unconditionally, so a caller that deliberately named one of
    // the folded kinds got `{integrations:[], skills:[], commands:[],
    // excluded:{teachingDocs:N}}` — the door counted the rows, refused to list
    // them, and pointed at a `kind:"builtin-tool"` hatch that returned nothing
    // either, because the built-in filter on the next line ran regardless of
    // what was asked. A count is not an answer to "list these"; naming a kind
    // IS the caller taking responsibility for the noise.
    const askedForBuiltins = kind === "builtin-tool";
    const askedForTeachingDocs = kind === "teaching-doc";

    const cappedInput = askedForBuiltins
      ? capabilities
      : capabilities.filter((c) => c.kind !== "builtin-tool");
    // PAGE: a browse (no query) is one default page, so it arrives whole under
    // the reply cap (measured 45,095 chars unpaged on the founder's pod); the
    // zero-hit rescue stays unbounded unless the caller set a `limit`.
    const pageLimitEff =
      limit ??
      (query
        ? zeroHitNote
          ? undefined
          : DEFAULT_QUERY_LIMIT
        : CAPABILITIES_PAGE_DEFAULT);
    // LIVE REACH: a verb whose reach is pod state (`http.get_json` → the
    // pod's allow-list) says it on its row, read only when such a row can be
    // shown. Stamped by the fold after the dedupe, like `blocked`.
    const { LIVE_REACH_VERBS, readLiveVerbReach } =
      await import("../../../services/proposals/part-reach.js");
    const liveNames = new Set<string>(LIVE_REACH_VERBS);
    const liveReach = await readLiveVerbReach(
      cappedInput.flatMap((c) =>
        c.kind === "skill" && liveNames.has(c.name) ? [c.name] : []
      )
    );
    const sections = sectionCapabilities(cappedInput, {
      limit: pageLimitEff,
      offset,
      liveReach,
    });
    const countRows = (x: {
      integrations: unknown[];
      skills: unknown[];
      commands: unknown[];
      builtins: unknown[];
    }) =>
      x.integrations.length +
      x.skills.length +
      x.commands.length +
      x.builtins.length;
    const rowsTotal =
      pageLimitEff === undefined
        ? 0
        : countRows(sectionCapabilities(cappedInput));
    const rowsShown = countRows(sections);
    const paging =
      pageLimitEff === undefined
        ? {}
        : {
            total: rowsTotal,
            offset,
            ...(offset + rowsShown < rowsTotal
              ? { nextOffset: offset + rowsShown }
              : {}),
          };
    const fullSections = sectionCapabilities(capabilities);

    // Teaching docs never land in ANY section (`sectionCapabilities` folds
    // them to a count), so an explicit ask is served by projecting the flat
    // rows here. Deduped on the ref the caller would open — the same "same
    // row" rule the sections use, applied to the identity that matters for a
    // doc — and capped by the caller's own `limit` when they set one.
    const allTeachingDocs = askedForTeachingDocs
      ? [
          ...new Map(
            capabilities
              .filter((c) => c.kind === "teaching-doc")
              .map((c) => [c.slug ?? c.id, c])
          ).values(),
        ]
      : [];
    const teachingDocs = allTeachingDocs
      .slice(offset, offset + (limit ?? allTeachingDocs.length))
      .map((c) => ({
        id: c.id,
        // What `synap_load_skill` takes. `null` only for a legacy row with no
        // slug — surfaced as null rather than silently swapped for the name,
        // which is not a ref any door resolves.
        ref: c.slug ?? null,
        name: c.name,
        description: c.description ?? null,
      }));

    return ok({
      ...(query
        ? await usingThis({
            userId,
            agentUserId,
            tools: toolsNamed(query, capabilities),
          })
        : {}),
      integrations: sections.integrations,
      skills: sections.skills,
      commands: sections.commands,
      ...(askedForBuiltins ? { builtins: sections.builtins } : {}),
      ...paging,
      ...(askedForTeachingDocs ? { teachingDocs } : {}),
      ...(builtInPack ? { builtInPack } : {}),
      // Honest, not hidden: these were folded out of the actionable view.
      //
      // `sections.builtins` now carries built-in tools as real ROWS (the
      // human catalogue renders them as a collapsed section). This adapter
      // deliberately does NOT forward them: over MCP a built-in already IS a
      // native tool the caller can invoke directly, so listing it again here
      // would be a second, weaker copy of something already in reach. The
      // asymmetry is the correct answer, not a gap — but the COUNT must
      // survive, or an agent loses the signal that anything was folded out.
      excluded: {
        ...sections.excluded,
        // Count what was actually WITHHELD, never what merely got folded by
        // the default. When the caller asked for the kind, the rows above are
        // the answer and only the `limit` remainder is still excluded —
        // reporting the full count next to the rows themselves was the same
        // "the door says one thing and does another" defect being fixed here.
        ...(askedForTeachingDocs
          ? { teachingDocs: allTeachingDocs.length - teachingDocs.length }
          : {}),
        // From the UNBOUNDED fold — when built-ins are NOT forwarded they
        // never entered `cappedInput`, so `sections.builtins` is empty and
        // would undercount every built-in the ranked cap never saw.
        builtinTools: fullSections.builtins.length - sections.builtins.length,
        // WORDING IS LOAD-BEARING — do not reintroduce the word "Core" here.
        // This note describes the `kind:"builtin-tool"` fold ONLY: those rows
        // mirror tools the MCP caller already holds natively, so re-listing
        // them would be a weaker second copy. It does NOT describe the Synap
        // Core PACK, which is a separate fold (`builtInPack` above) whose
        // verbs — `entity.delete`, `entity_facet.detach` and 32 others — are
        // NOT MCP tools and are reachable only via `synap_run_capability`.
        // Saying "Core built-in tools are already available to you directly as
        // MCP tools" conflated the two folds and was read as a claim about the
        // pack: an agent concluded deletion was impossible and told the user
        // so. Name the mechanism, never the reassurance.
        note:
          "Built-in TOOL rows mirror MCP tools you already hold natively; teaching docs are prose, not actions — both are folded out of this actionable view by DEFAULT. " +
          'Pass kind:"builtin-tool" or kind:"teaching-doc" to list them here instead, ' +
          'or call synap_load_skill("catalog") for every teaching doc grouped by topic (your own authored skills included, under "yours"). ' +
          "SEPARATELY: the Synap Core pack's verbs (entity.delete, entity_facet.detach, …) are NOT MCP tools — run them with " +
          'synap_run_capability({ verbId: "entity.delete", … }) and list them with synap_list_capabilities({ containerId: "<Synap Core container id>" }).',
      },
      ...(zeroHitNote || containerNote
        ? { note: [zeroHitNote, containerNote].filter(Boolean).join(" ") }
        : {}),
    });
  },
  synap_run_capability: async (ctx) => {
    const {
      toolName,
      args,
      userId,
      apiKeyScopes,
      agentUserId,
      requestedWorkspaceId,
      sessionId,
    } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    // Confined workspace (service-key clamp) — not the raw model-supplied id.
    const wsId = requestedWorkspaceId as string;
    const { executeCapability } =
      await import("../../../services/capabilities/execute-capability.js");
    const outcome = await executeCapability({
      // Idempotency: a retried capability run resolves to the prior run's
      // proposal/result rather than firing twice. (Direct external-send verbs
      // still carry the residual double-send gap — see the decision below.)
      idempotencyKey: args.idempotencyKey,
      verbId: args.verbId,
      skillId: args.skillId,
      parameters: args.parameters,
      // Which of the capability's connections runs. The tool advertised no such
      // field until the schema was derived from the shared contract, so an
      // agent whose capability had two connected accounts had no way to say
      // which one to send from.
      connectionSelector: args.connectionSelector,
      workspaceId: wsId,
      userId,
      // Thread the acting agent (set on agent-key remap) so an agent WRITE verb
      // is governed by grant/propose — consistent with every other write proc
      // in this adapter. Omitting it laundered agent writes into operator runs.
      agentUserId: agentUserId ?? null,
      // Ambient focus session of this MCP turn (X-Session-Id → ctx.sessionId,
      // the SAME source synap_create_verb reads). Lands on the resulting
      // `capability.run` proposal's session_id column; null outside a session.
      sessionId: sessionId ?? null,
      ...(readReasoning(args) ? { reasoning: readReasoning(args) } : {}),
    });
    // Named beside the outcome, never in its way: the playbooks this tool is a
    // step of, for a run that follows none.
    const { entityId, to } = (args.parameters ?? {}) as Record<string, unknown>;
    const record = [entityId, to].find(
      (v): v is string => z.string().uuid().safeParse(v).success
    );
    const using = await usingThis({
      userId,
      agentUserId,
      tools: args.verbId ? [args.verbId] : [],
      ...(record ? { entityId: record } : {}),
      sessionId,
    });
    // Surface the same discriminated outcome the hub door returns, in a shape
    // the agent reads naturally (proposed is NOT an error). A `kind:"error"`
    // (the verb ran and its handler failed) surfaces as an error to the agent —
    // the adapter's `{ error }` convention — not a success payload.
    if (outcome.kind === "error") {
      // `errorClass`/`providerRef` ride ALONGSIDE the human message (set when the
      // failure came from a provider dispatch). Without them this agent-facing
      // door cannot tell a retryable provider blip from a credential expiry that
      // needs a reconnect — the same signal the Hub door surfaces on its 424.
      return ok({
        error: outcome.message,
        ...using,
        ...(outcome.errorClass ? { errorClass: outcome.errorClass } : {}),
        ...(outcome.providerRef ? { providerRef: outcome.providerRef } : {}),
        // A rate limit's time to try again, a provider setup's own link:
        // what the agent acts on (Sources wave 9783abbc, defect 5).
        ...(outcome.retryAt ? { retryAt: outcome.retryAt } : {}),
        ...(outcome.setupUrl ? { setupUrl: outcome.setupUrl } : {}),
        // The verb's own refusal code (`PDF_ENGINE_OFF`, …): a field to
        // branch on, never parsed out of the sentence.
        ...(outcome.reasonCode ? { reasonCode: outcome.reasonCode } : {}),
        // REPAIR — the structured argument diagnosis ({missing, wrongType,
        // unknown}) when the call was refused for bad parameters. The whole
        // point of validating BEFORE filing a proposal is that the agent can
        // fix the call itself in one round trip; a bare "invalid arguments"
        // string leaves it guessing, which is the 42%-of-tool-failures class
        // this exists to close. Computed by the service and forwarded by no
        // door until now — caught by `cross-door-field-parity`, which is the
        // same shape as the `truncated` field that shipped unpopulated.
        ...(outcome.repair ? { repair: outcome.repair } : {}),
        // CONNECTION moment — a no_connection/auth failure carries the link to
        // the card where the account is connected. Without this the `errorClass`
        // told the agent WHAT kind of failure it was and nothing about where to
        // fix it, which is the same dead end the deny path had.
        ...(outcome.enable ? { enable: outcome.enable } : {}),
      });
    }
    return ok({ ...outcome, ...using });
  },
  synap_create_verb: async (ctx) => {
    const { toolName, args, userId, apiKeyScopes, agentUserId, sessionId } =
      ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);

    // Hard constraints 1 (declarative-only) + 2's field shape are enforced
    // in a pure, unit-tested helper — see validate-create-verb.test.ts.
    const validated = validateCreateVerbInput(args);
    if (!validated.ok) {
      return ok({ error: validated.error });
    }
    const input = validated.data;

    // Hard constraint 2: toolName must ALREADY be installed/credentialed for
    // the caller (pod-wide, or the given workspace) — this door only ADDS a
    // verb to an existing tool. It never creates a tool/connection as a
    // side effect. Predicate + error wording are the SHARED ones
    // (`parentToolWhere`/`parentToolMissingMessage` in create-declarative-verb.ts)
    // so this door and tRPC `capabilities.registry.createVerb` cannot drift.
    const [existingTool] = await db
      .select({
        id: toolsTable.id,
        name: toolsTable.name,
        config: toolsTable.config,
      })
      .from(toolsTable)
      .where(
        parentToolWhere({
          userId,
          toolName: input.toolName,
          workspaceId: input.workspaceId,
        })
      )
      .limit(1);
    if (!existingTool) {
      return ok({
        error: parentToolMissingMessage(input.toolName, input.workspaceId),
      });
    }

    // Hard constraint 4: reuse the canonical ProviderVerbSpec shape via the
    // SHARED builder (`buildProviderVerbSpec` in create-declarative-verb.ts) —
    // the tRPC door assembles the same object, so the two cannot drift.
    const providerSpec = buildProviderVerbSpec(input);

    // Hard constraint 3: reuse the SAME governed door POST /skills uses
    // (skillsRouter.create) — checkPermissionOrPropose runs INSIDE it. No
    // bypass flag, no direct db.insert here.
    const skillsCtx = await createHubProtocolCallerContext(
      userId,
      apiKeyScopes,
      input.workspaceId ?? null,
      undefined,
      sessionId,
      agentUserId ?? null
    );
    const skillsCaller = regularSkillsRouter.createCaller(skillsCtx as never);
    const result = await skillsCaller.create({
      workspaceId: input.workspaceId,
      kind: "declarative",
      scope: input.workspaceId ? "workspace" : "pod",
      name: input.verbName,
      description: input.description,
      providerSpec: providerSpec as unknown as Record<string, unknown>,
      parameters: input.parameters,
      metadata: createdVerbMetadata(input),
      // Fixed alongside this tool: skills.create's own checkPermissionOrPropose
      // call was missing agentUserId entirely (no input field for it existed),
      // so an agent-initiated create was evaluated as if the human owner did
      // it directly. Now threaded through, mirroring entities.ts's pattern.
      agentUserId: agentUserId ?? undefined,
      ...(readReasoning(args) ? { reasoning: readReasoning(args) } : {}),
    });

    // WIRING — the MCP door used to write NONE of the edges the tRPC door
    // writes, so an agent-authored verb was born ORPHANED (invisible under its
    // tool, on its card, in the Bricks registry). Same SHARED `wireCreatedVerb`
    // both doors call now, on the same governed context used for the create.
    // Only on `created`; a `proposed` skill row does not exist yet.
    const wiring =
      result.status === "created"
        ? await wireCreatedVerb(skillsCtx as never, {
            skillId: result.id,
            parentToolId: existingTool.id,
            verbName: input.verbName,
            ...(input.description ? { description: input.description } : {}),
            parameters: input.parameters,
          })
        : { requires: false, catalogued: false, capabilityIds: [] };

    // The base URL a vault tool composes `pathTemplate` onto
    // (`tools.config.baseUrl`, external-dispatch.ts). A broker tool's base
    // lives with the broker, so it is not checked.
    const toolBaseUrl = (existingTool.config as { baseUrl?: unknown } | null)
      ?.baseUrl;
    const pathWarning = repeatedBaseSegmentWarning(
      typeof toolBaseUrl === "string" ? toolBaseUrl : undefined,
      input.pathTemplate
    );

    return ok({
      ...(pathWarning ? { warnings: [pathWarning] } : {}),
      ...result,
      wiring,
    });
  },
  synap_list_automations: async (ctx) => {
    const {
      toolName,
      args,
      userId,
      apiKeyScopes,
      caller,
      requestedWorkspaceId,
    } = ctx;
    requireScope(apiKeyScopes, "mcp.read", toolName);
    // Same door the IS/UI use (hubAutomationsRouter.listAutomations →
    // automationsRouter.list): access-layer visibility floor + pod-wide globals,
    // narrowed by the workspace lens when present. No lens → all accessible.
    const autoLimit = pageLimit(args.limit, AUTOMATIONS_PAGE_DEFAULT, 99);
    const autoOffset = pageOffset(args.offset);
    const result = await caller.automations.listAutomations({
      userId,
      workspaceId: requestedWorkspaceId ?? null,
      status: args.status,
      // One row past the page tells whether another page exists.
      limit: autoLimit + 1,
      offset: autoOffset,
    });
    const rows0 = (result as { automations?: Array<Record<string, unknown>> })
      .automations;
    if (!Array.isArray(rows0)) return ok(result);
    const paging = {
      offset: autoOffset,
      ...(rows0.length > autoLimit
        ? { nextOffset: autoOffset + autoLimit }
        : {}),
    };
    const rows = rows0.slice(0, autoLimit);
    if (args.detail === "full") {
      return ok({ ...result, automations: rows, ...paging });
    }
    return ok({
      ...result,
      automations: rows.map(toAutomationDigest),
      ...paging,
      note: AUTOMATIONS_DIGEST_NOTE,
    });
  },
  synap_trigger_automation: async (ctx) => {
    const {
      toolName,
      args,
      userId,
      apiKeyScopes,
      agentUserId,
      caller,
      requestedWorkspaceId,
    } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    // The input takes blanks: a blank id is refused here.
    if (args.id.trim() === "") {
      return ok({ error: "id (automation UUID) is required" });
    }
    // Mirror the EXISTING trigger path exactly (hubAutomationsRouter.trigger
    // Automation → automationsRouter.trigger): identified by id, gated by
    // assertWorkspaceWrite on the automation's REAL workspace, then enqueued.
    // A RUN is CODE EXECUTION: `automation.execute` is NOT in
    // DEFAULT_AUTO_APPROVE, so when `agentUserId` is present (i.e. an AGENT is
    // asking) `automations.trigger` routes through `checkPermissionOrPropose`
    // and returns `{ status: "proposed", proposalId }` — see
    // routers/automations.ts:1145-1172. On approval the `automation/execute`
    // proposal executor re-triggers as the APPROVER with no agentUserId, which
    // takes the operator branch and actually enqueues the run.
    // (An operator-initiated call — no agentUserId — is DIRECT and returns
    // `{ status: "triggered", runId }`.)
    // The entity writes the run performs downstream
    // are separately governed by the automation-governance gate keyed off the
    // automation's OWNING agent (checkAutomationWriteOrPropose), so an agent
    // launching a run never launders those writes past governance.
    // Workspace scoping: pass the confined lens (requestedWorkspaceId) — the
    // trigger proc rejects a mismatch, so a lens-scoped call only fires that
    // lens's automations; call with no workspace lens to run a pod-wide one.
    const result = await caller.automations.triggerAutomation({
      userId,
      workspaceId: requestedWorkspaceId ?? null,
      id: args.id,
      payload: args.payload,
      agentUserId: agentUserId ?? undefined,
      ...(readReasoning(args) ? { reasoning: readReasoning(args) } : {}),
    });
    return ok(result);
  },
  synap_create_automation: async (ctx) => {
    const {
      toolName,
      args,
      userId,
      apiKeyScopes,
      agentUserId,
      caller,
      requestedWorkspaceId,
    } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    // The input takes blanks: a blank name is refused here.
    if (args.name.trim() === "") {
      return ok({ error: "name is required" });
    }
    const flow = args.flowDefinition;
    // ── Capability-step validation (BEFORE the governance gate) ────────────
    // A `capability` node names a VERB; nothing used to check that the verb
    // exists, so an agent could create an automation whose step calls a verb
    // that was never installed — it then fails (or silently does nothing) at
    // run time. Resolve every capability step against what THIS CALLER can
    // see, through the same access-scoped `listCapabilities` registry door
    // `synap_list_capabilities` uses, so a flow can never be validated against
    // capabilities the caller cannot see.
    //
    // This runs BEFORE `createAutomation`, i.e. before governance: a bad flow
    // is rejected on its MERITS, and a `status:"proposed"` result (a success —
    // the write is queued for review) is never turned into an error.
    {
      const { validateFlowCapabilities } =
        await import("../validate-automation-flow.js");
      const flowVerdict = await validateFlowCapabilities(flow.nodes, {
        loadIndex: async () => {
          const { listCapabilities } =
            await import("../../../services/capabilities/capability-registry.js");
          // Validate against what the RUN will resolve: the owner
          // `automations.create` stamps (the person), whose lens also holds
          // the skills its agent made (they are the person's).
          const owner = await ownerAndActor(db, userId, agentUserId);
          const caps = await listCapabilities({
            workspaceId: requestedWorkspaceId ?? null,
            userId: owner.ownerId,
          });
          const verbIds = new Set<string>();
          const capabilityIds = new Set<string>();
          for (const cap of caps) {
            capabilityIds.add(cap.id);
            // Two resolution paths, both real: the process builder picks a
            // verb out of a tool's verb catalog (`ToolVerbCatalogEntry.id`),
            // and `executeCapability` resolves a bare verbId against
            // `skills.name`. A skill row surfaces here as a `skill` /
            // `teaching-doc` capability whose `name` IS that skill name.
            for (const verb of cap.verbs ?? []) verbIds.add(verb.id);
            if (cap.kind === "skill" || cap.kind === "teaching-doc") {
              verbIds.add(cap.name);
            }
          }
          return { verbIds, capabilityIds };
        },
        // Best-effort suggestion: the pod-local Control-Plane catalog cache —
        // the SAME read the `market.search` builtin verb performs. Failure,
        // timeout or an empty result degrades to silence; the validation
        // error still stands and nothing is ever auto-installed.
        searchMarketplace: async (verbId) => {
          const { queryCatalogCache } =
            await import("../../../services/capabilities/catalog-cache-query.js");
          let rows = await queryCatalogCache({
            query: verbId,
            kind: "capability",
            limit: 3,
          });
          // Catalog matching is literal substring, so a namespaced verb
          // ("gmail.send") rarely matches a package NAME. Retry on the
          // namespace segment, which usually IS the provider's name.
          const ns = verbId.includes(".") ? verbId.split(".")[0] : "";
          if (rows.length === 0 && ns) {
            rows = await queryCatalogCache({
              query: ns,
              kind: "capability",
              limit: 3,
            });
          }
          return rows.map((r) => ({
            slug: r.slug,
            name: r.name,
            kind: r.kind,
          }));
        },
        // Ticket c7e2afa2 (founder, option C): a verb that is a skill still in
        // review stays refused, and the error names the proposal. Read through
        // the access layer AND the review queue's own floor
        // (`proposalUserFloor`, lens ∪ authored), so it can never name a
        // proposal the person could not open. The skill name is the one the
        // `skill/create` executor reads (`data.data.name`).
        findPendingProposals: async (verbIds) => {
          const { and, eq, inArray, desc, drizzleSql, proposals } =
            await import("@synap/database");
          const { ProposalStatus } = await import("@synap/database/schema");
          const { proposalUserFloor } =
            await import("../../proposals/scope-conditions.js");
          const { openLink } = await import("../../../utils/deep-links.js");
          const skillName = drizzleSql<string>`${proposals.data} -> 'data' ->> 'name'`;
          const rows = await scopedDb(
            AccessContext.agent({ userId, agentUserId })
          ).findMany<{ id: string; data: unknown }>(proposals, {
            columns: { id: true, data: true },
            where: and(
              eq(proposals.status, ProposalStatus.PENDING),
              eq(proposals.targetType, "skill"),
              eq(proposals.proposalType, "create"),
              inArray(skillName, verbIds),
              proposalUserFloor(userId)
            ),
            orderBy: desc(proposals.createdAt),
            limit: verbIds.length * 3,
          });
          return rows.map((r) => {
            const data = (r.data ?? {}) as {
              summary?: unknown;
              data?: { name?: unknown; kind?: unknown };
            };
            const summary =
              typeof data.summary === "string" ? data.summary : null;
            const kind =
              typeof data.data?.kind === "string" ? data.data.kind : null;
            return {
              verbId: String(data.data?.name ?? ""),
              proposalId: r.id,
              ...(summary ? { title: summary } : {}),
              reviewUrl: openLink(r.id),
              ...(kind ? { skillKind: kind } : {}),
            };
          });
        },
      });
      if (!flowVerdict.ok) return ok({ error: flowVerdict.error });
    }

    // resultRouting (optional) threads into metadata.resultRouting — the SET
    // path for the per-entity/per-type run routing. We build the FULL metadata
    // bag here (a create, not an update), so no wholesale-replace hazard.
    const { resultRouting } = args;
    const metadata: Record<string, unknown> = {
      ...args.metadata,
      ...(resultRouting ? { resultRouting } : {}),
    };
    // GOVERNED create (hubAutomationsRouter.createAutomation → automationsRouter
    // .create). With agentUserId set, create routes through checkPermission
    // OrPropose → status:"proposed" (no row written); on approval the approve-
    // executor re-runs create and materializes a real automation. Default
    // status "active" (not draft) so an approved automation is immediately
    // live — mirrors synap_create_playbook.
    const result = await caller.automations.createAutomation({
      userId,
      agentUserId: agentUserId ?? undefined,
      // Provenance is branded by the hub createAutomation door itself
      // (source: agentUserId ? "agent" : "intelligence" → createdVia:"ai"),
      // so the MCP caller passes agentUserId and needs no explicit source.
      workspaceId: requestedWorkspaceId ?? null,
      name: args.name,
      description: args.description,
      triggerType: args.triggerType,
      triggerConfig: args.triggerConfig ?? {},
      flowDefinition: flow,
      status: args.status ?? "active",
      metadata,
      ...(readReasoning(args) ? { reasoning: readReasoning(args) } : {}),
    });
    return ok(result);
  },
  /**
   * The edit twin of `synap_create_automation`: no MCP tool could edit an
   * automation's steps (knowledge 8685eecb / b4df2176), so an agent could
   * create a flow and never propose a correction to it.
   *
   * ROUTING. Through `hubAutomationsRouter.updateAutomation` →
   * `automationsRouter.update`, the SAME door the person's editor, Hub REST
   * `PATCH /automations/{id}` and the CLI use. That door validates the new
   * steps (node contract, verbs, playbooks, cycles) BEFORE governance (an
   * activation proposal included), and an
   * agent's edit goes through `gateAgentAutomationChange` (the structure
   * floor proposes; "proposed" is success). Nothing here writes directly.
   */
  synap_update_automation: async (ctx) => {
    const {
      toolName,
      args,
      userId,
      apiKeyScopes,
      caller,
      requestedWorkspaceId,
    } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    // The input takes blanks: a blank id is refused here.
    if (args.id.trim() === "") {
      return ok({ error: "id (automation UUID) is required" });
    }
    if (args.name !== undefined && args.name.trim() === "") {
      return ok({ error: "name cannot be blank: omit it to keep the name" });
    }
    const changes = [
      "name",
      "description",
      "triggerType",
      "triggerConfig",
      "flowDefinition",
      "status",
      "metadata",
    ] as const;
    if (!changes.some((k) => args[k] !== undefined)) {
      return ok({
        error: `Nothing to change: send at least one of ${changes.join(", ")}.`,
      });
    }
    try {
      const result = await caller.automations.updateAutomation({
        userId,
        workspaceId: requestedWorkspaceId ?? null,
        id: args.id,
        name: args.name,
        description: args.description,
        triggerType: args.triggerType,
        triggerConfig: args.triggerConfig,
        flowDefinition: args.flowDefinition,
        status: args.status,
        metadata: args.metadata,
        ...(args.expectedVersion !== undefined
          ? { expectedVersion: args.expectedVersion }
          : {}),
        ...(readReasoning(args) ? { reasoning: readReasoning(args) } : {}),
      });
      return ok(result);
    } catch (err) {
      if (err instanceof TRPCError && err.code === "NOT_FOUND") {
        return ok({
          status: "not_found",
          error: `No automation ${args.id}. Find ids with synap_list_automations.`,
        });
      }
      // A refused definition names what to fix (BAD_REQUEST from the door's
      // validator): hand it back, so the agent can correct and resend.
      if (err instanceof TRPCError && err.code === "BAD_REQUEST") {
        return ok({ status: "invalid", error: err.message });
      }
      // The definition moved since the agent read it: hand back the version
      // to re-read against.
      const currentVersion =
        err instanceof TRPCError && err.code === "CONFLICT"
          ? (err.cause as { currentVersion?: unknown } | undefined)
              ?.currentVersion
          : undefined;
      if (typeof currentVersion === "number") {
        return ok({
          status: "stale",
          currentVersion,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      throw err;
    }
  },
  /**
   * ONE discovery door across four catalogs (capabilities, intents,
   * playbooks, member spaces). See
   * `services/capabilities/find-intent.ts` for every founder decision it
   * encodes; this adapter only reads args and hands the result back whole.
   */
  synap_find: async (ctx) => {
    const { toolName, args, userId, apiKeyScopes, agentUserId } = ctx;
    requireScope(apiKeyScopes, "mcp.read", toolName);
    // The input takes blanks: a blank intent is refused here.
    const intent = args.intent.trim();
    if (!intent) {
      return ok({
        error:
          'intent is required — say what you want to DO, in your own words (e.g. "send an email to a client"). To browse instead of search, call synap_list_capabilities with no query.',
      });
    }
    // An EMPTY catalogs list is refused, like tRPC `knowledge.find` (`.min(1)`):
    // it used to read as "all of them", an answer to a question nobody asked.
    // Omitting `catalogs` is how to say "all".
    if (Array.isArray(args.catalogs) && args.catalogs.length === 0) {
      return ok({
        error:
          "catalogs is an empty list — name at least one catalog to search, or omit `catalogs` to search all of them.",
      });
    }
    // Same lens rule as synap_list_capabilities: absent = POD altitude, which
    // is what "what can this pod do?" almost always means. A LENS, never an
    // authorization — `listCapabilities` reads null as pod altitude.
    // The input takes blanks: a blank id is the pod lens.
    const wsId = args.workspaceId?.trim() ? args.workspaceId : null;
    // READ FLOOR + the search itself: the ONE entry every find door uses
    // (`findForCaller`), so this door and tRPC `knowledge.find` cannot
    // disagree about whose lens is readable.
    const { findForCaller } =
      await import("../../../services/capabilities/find-intent.js");
    const found = await findForCaller({
      intent,
      workspaceId: wsId,
      userId,
      ...(agentUserId ? { agentUserId } : {}),
      // Omitted = all of them; an empty list was refused above.
      ...(args.catalogs ? { catalogs: args.catalogs } : {}),
      ...(args.limit !== undefined ? { limit: args.limit } : {}),
      ...(args.explain === true ? { explain: true } : {}),
    });
    if (!found.ok) {
      return ok({
        error: `Forbidden: no access to workspace ${found.forbidden}`,
      });
    }
    return ok({
      ...(await usingThis({
        userId,
        agentUserId,
        tools: toolsNamed(
          intent,
          (found.result.capabilities?.matches ?? []).map(({ action }) => ({
            verbs: action.verbId
              ? [{ id: action.verbId, intent: action.intent }]
              : [],
          }))
        ),
      })),
      ...found.result,
    });
  },
} satisfies McpHandlerMap;
