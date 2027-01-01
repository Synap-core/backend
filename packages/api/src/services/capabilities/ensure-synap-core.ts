/**
 * synap-core bootstrap (W5) — seed the FIRST first-party built-in capability.
 *
 * `synap-core` is a pod-wide capability whose two skills are Tier-0 `builtin`
 * verbs (`channel.create`, `feed.post`). Seeding it proves a first-party op runs
 * in-process through the SAME governed executeCapability path as an external verb,
 * with no Intelligence-Service hop. The verbs' handlers live in `builtin-verbs.ts`;
 * this module only registers the capability + its skill rows so the verbs are
 * discoverable + runnable.
 *
 * Idempotent: the capability is created through the ONE governed creation door
 * (`createCapabilityFromDefinition`, which is itself idempotent per-skill/container),
 * and this function additionally short-circuits when a pod-wide capability named
 * "Synap Core" already exists — so re-running on every boot is a cheap no-op.
 *
 * ── WHY EVERY SKILL HERE CARRIES AN `intent` ──────────────────────────────────
 * The routing axis is a real COLUMN (`skills.intent`, migration 0292) written by
 * the applier from each definition skill's TOP-LEVEL `intent`. Without one, a
 * verb is INVISIBLE to `list_capabilities({intent})` — not broken, just
 * unroutable, and silently so.
 *
 * This definition declares `tools: []`, so there is no tool catalog to derive
 * from: the migration-0292 backfill cannot help these rows (it derives from
 * `tools.capabilities[]`, and there is none). The declaration below is the ONLY
 * thing that can make them routable, which is why it is on every skill rather
 * than left to a backfill.
 *
 * The values come from the CLOSED vocabulary (`ABSTRACT_VERBS` + the
 * `publish_post` row from migration 0284). A verb that genuinely does not fit —
 * a pod-INTERNAL operation that never reaches the outside world — is left unset
 * ON PURPOSE and pinned in
 * `__tripwires__/builtin-verb-intent-reachability.tripwire.test.ts`, so the
 * omission is a recorded decision rather than an oversight.
 *
 * WIRING: called through `seedForOwner` (`services/seed-for-owner.ts`), at pod
 * startup, as soon as a pod that had no owner has one, and by an install that
 * comes before either. It resolves the pod-owner identity itself. It is
 * intentionally NON-FATAL: with no owner yet it is skipped with a log line.
 */

import { PAGE_PAPER } from "@synap-core/markdown-core/made-page";
import { TRPCError } from "@trpc/server";
import { createLogger } from "@synap-core/core";
import {
  db,
  and,
  eq,
  isNull,
  inArray,
  capabilities,
  runOutsideRequestContext,
  skills,
  withAdvisoryLock,
} from "@synap/database";
import { runOwnerSeed } from "../owner-seed.js";
import {
  changeSeededTools,
  noteBuiltInRemoved,
  readSeededTools,
  SYNAP_CORE_NAME,
} from "./built-in-tools-seeded.js";
import { resolvePodOwnerUserId } from "./pod-owner.js";
import type { CapabilityDefinition } from "@synap/playbooks";

import { createCapabilityFromDefinition } from "./create-from-definition.js";
import { SITE_ADAPTERS } from "./web-read/registry.js";

/**
 * The sites the built-in reader has its own reader for — DERIVED from the
 * adapter registry, so `web.read`'s description never names a site the pod
 * cannot read or misses one it can.
 */
const BUILTIN_SITE_NAMES = SITE_ADAPTERS.map((a) => a.name).join(", ");
import { capabilityDefinitionDrift } from "./capability-drift.js";
import { tellBuiltInTools } from "./built-in-tools-notice.js";
import type { Context } from "../../context.js";

const logger = createLogger({ module: "ensure-synap-core" });

/** The inline definition applied through the governed creation door. */
export const SYNAP_CORE_DEFINITION: CapabilityDefinition = {
  key: "synap-core",
  name: SYNAP_CORE_NAME,
  description:
    "First-party in-process Synap operations (Tier-0 builtin verbs), governed and run on the pod. Most need no Intelligence-Service hop; AI-backed verbs (e.g. ai.triage) call the IS internally but still execute in-process, not as an IS-routed skill.",
  tools: [],
  skills: [
    {
      name: "channel.create",
      kind: "builtin",
      scope: "pod",
      description:
        "Create a channel in the acting workspace (delegates to the governed createChannel path).",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string" },
          agentSlug: { type: "string" },
          parentChannelId: { type: "string", format: "uuid" },
          branchPurpose: { type: "string" },
          metadata: { type: "object" },
        },
      },
    },
    {
      name: "feed.post",
      kind: "builtin",
      scope: "pod",
      // DECLARED none (not omitted): it posts a message into a Synap channel,
      // not a post on a social account. Tagged `publish_post`, it was listed as
      // a publishing tool beside Unipile and Postiz (Content Studio review,
      // 3 Nov). `null` makes the applier clear the tag on pods seeded before
      // (an omitted intent is left alone).
      intent: null,
      description:
        "Post a message into a channel; mirrors to a bound Discord channel if present.",
      parameters: {
        type: "object",
        required: ["channelId", "content"],
        properties: {
          channelId: { type: "string", format: "uuid" },
          content: { type: "string" },
          metadata: { type: "object" },
        },
      },
    },
    {
      name: "ai.triage",
      kind: "builtin",
      scope: "pod",
      intent: "enrich_entity",
      description:
        "Batch-classify emails (relevance + category + summary) via the IS mail_triage tool. AI-backed builtin used by the mail-feed automation.",
      parameters: {
        type: "object",
        required: ["emails"],
        properties: {
          emails: { type: "array" },
          mutedCategories: { type: "array" },
        },
      },
    },
    {
      name: "ai.generate",
      kind: "builtin",
      scope: "pod",
      intent: "run_external_job",
      description:
        "Synchronous single-shot LLM completion via the IS generate tool. Returns the raw text, or (when json:true) the parsed JSON object — stored flat as the automation step's output, so downstream nodes read steps.<id>.output.<field> (one .output, same rule for every node). Read-only (pure compute, no mutation): auto-runs inside an automation without a proposal.",
      parameters: {
        type: "object",
        required: ["prompt"],
        properties: {
          system: {
            type: "string",
            description: "Optional system instruction.",
          },
          prompt: {
            type: "string",
            description:
              "The user prompt (fenced as untrusted content IS-side).",
          },
          json: {
            type: "boolean",
            description:
              "When true, parse the model output as JSON and return the object as `output`.",
          },
          maxTokens: {
            type: "number",
            minimum: 1,
            maximum: 2000,
            description: "Completion token cap (default 800).",
          },
        },
      },
    },
    {
      name: "message.interpret",
      kind: "builtin",
      scope: "pod",
      intent: "capture_into_pod",
      description:
        "Interpret a message's content into a GOVERNED proposal: runs the AI extraction engine (the same client.structure the capture path uses) over `content` and files ONE pending import.graph proposal via the shared capture proposal door — so an automation/playbook node can turn an inbound message into a review-inbox suggestion. `guidelines` is natural-language extraction bias (injected as the structure `instructions`). `workspaceId` scopes the proposal; `channelId`/`entityId` are accepted context. Read-only w.r.t. graph data (files a human-governed review item, never a direct write): auto-runs inside an automation. Returns { status, proposalId?, reviewUrl?, entityCount, relationCount } — or { status:'no_proposal', reason } when nothing durable was extracted.",
      parameters: {
        type: "object",
        required: ["content"],
        properties: {
          content: {
            type: "string",
            description: "The message text to interpret.",
          },
          channelId: {
            type: "string",
            description:
              "Optional originating channel id (context/provenance).",
          },
          entityId: {
            type: "string",
            description: "Optional subject entity id (context/anchoring).",
          },
          workspaceId: {
            type: "string",
            description:
              "Optional workspace lens to scope the emitted proposal to (defaults to the acting run's lens, else pod-wide).",
          },
          guidelines: {
            type: "string",
            description:
              "Optional natural-language extraction bias, injected as the structure pass's instructions.",
          },
          sourceMessageId: {
            type: "string",
            description:
              "Optional id of the Synap message being interpreted (messages.id, a uuid). Stamped on the kept raw capture as its source message. Not the provider's native message id.",
          },
        },
      },
    },
    {
      name: "output.generate",
      kind: "builtin",
      scope: "pod",
      intent: "generate_media",
      description:
        "Generate output: place a multi-slide artboard deck (carousel/deck) onto a whiteboard, one artboard per slide, through the governed place door (the same write as synap_place_on_board).",
      parameters: {
        type: "object",
        required: ["boardId", "preset", "slides"],
        properties: {
          boardId: { type: "string", format: "uuid" },
          preset: { type: "string" },
          title: { type: "string" },
          slides: {
            type: "array",
            items: {
              type: "object",
              required: ["html"],
              properties: {
                html: { type: "string" },
                title: { type: "string" },
              },
            },
          },
          options: { type: "object" },
        },
      },
    },
    // ── Read/resolve half (W6) — GENERIC primitives (no feature/CRM logic) ──────
    {
      name: "entity.query",
      kind: "builtin",
      scope: "pod",
      intent: "list_records",
      description:
        "READ entities selected by EXACTLY ONE of `profileSlug` (a single kind/role slug) or `roleCategory` (every role tagged that category — dynamic, no enumeration), scoped to the caller's floor. Optional JSONB property-equality filter and workspace lens. Returns { entities[], count }. Read-only: auto-runs, scoped by the access layer.",
      parameters: {
        type: "object",
        properties: {
          profileSlug: {
            type: "string",
            description:
              "A single kind/role slug (e.g. 'task', 'solution-provider'). Mutually exclusive with roleCategory.",
          },
          roleCategory: {
            type: "string",
            description:
              "Match entities wearing ANY role-facet whose profile carries this role_category (e.g. 'provider'). Dynamic set — future roles tagged the category qualify with no query change. Mutually exclusive with profileSlug.",
          },
          filter: {
            type: "object",
            description: "Property equality pairs { key: value } (JSONB ->>).",
          },
          workspaceId: { type: "string", format: "uuid" },
          scope: {
            type: "string",
            enum: ["workspace", "pod"],
            description:
              "'workspace' (default) = explicit workspaceId, else the acting workspace lens, else the full user floor. 'pod' = explicit opt-in to enumerate POD-WIDE entities (workspaceId IS NULL, owner-gated) even under an active workspace lens; an explicit workspaceId is ignored under 'pod'.",
          },
          limit: { type: "number", minimum: 1, maximum: 100 },
        },
      },
    },
    {
      name: "channel.resolve",
      kind: "builtin",
      scope: "pod",
      description:
        "READ the channel(s) bound to a context object, optionally filtered by channelType and/or branchPurpose (both PARAMETERS — no assumption about which is 'the client channel'). Pass branchPurpose:'team' to resolve the firewall-safe team channel. Returns { channelId|null, channels[] }. Read-only. A client-comms result must never be used as a post target (the firewall blocks it).",
      parameters: {
        type: "object",
        required: ["contextObjectType", "contextObjectId"],
        properties: {
          contextObjectType: { type: "string" },
          contextObjectId: { type: "string", format: "uuid" },
          channelType: { type: "string" },
          branchPurpose: { type: "string" },
        },
      },
    },
    {
      name: "channel.ensure",
      kind: "builtin",
      scope: "pod",
      description:
        "Find-or-create a THREAD channel bound to a context object (governed find-or-create; membership-checked). Returns { channelId, created }.",
      parameters: {
        type: "object",
        required: ["contextObjectType", "contextObjectId"],
        properties: {
          contextObjectType: { type: "string" },
          contextObjectId: { type: "string", format: "uuid" },
          title: { type: "string" },
          agentSlug: { type: "string" },
        },
      },
    },
    {
      name: "channel.bind",
      kind: "builtin",
      scope: "pod",
      description:
        "Bind an ALREADY-EXISTING channel to a context object (inbound-first case). Delegates to the governed updateChannel path (ownership + membership checked); passes branchPurpose (firewall role) through. Returns { bound, channelId }. Sets a binding only — never posts.",
      parameters: {
        type: "object",
        required: ["channelId", "contextObjectType", "contextObjectId"],
        properties: {
          channelId: { type: "string", format: "uuid" },
          contextObjectType: { type: "string" },
          contextObjectId: { type: "string", format: "uuid" },
          branchPurpose: { type: "string" },
        },
      },
    },
    {
      name: "graph.relations",
      kind: "builtin",
      scope: "pod",
      description:
        "READ typed relation edges touching an entity (direction outbound|inbound|both, optional relationType filter), scoped to the caller's floor. Returns { relations[] }. Read-only.",
      parameters: {
        type: "object",
        required: ["entityId"],
        properties: {
          entityId: { type: "string", format: "uuid" },
          direction: { type: "string", enum: ["outbound", "inbound", "both"] },
          relationType: { type: "string" },
          limit: { type: "number", minimum: 1, maximum: 200 },
        },
      },
    },
    {
      name: "graph.neighbours",
      kind: "builtin",
      scope: "pod",
      description:
        "READ the entities whose stored embedding is closest to an entity's (k 1-50, minSim 0.5-0.99), as link CANDIDATES only: never proposes or writes a link. Excludes the entity, anything already linked to it, and deleted records; similarity >= 0.92 is flagged possibleDuplicate (a merge candidate, not a link). Returns { status: ok, neighbours[] } | { status: no_vector } | { status: not_found }. Read-only.",
      parameters: {
        type: "object",
        required: ["entityId"],
        properties: {
          entityId: { type: "string", format: "uuid" },
          k: { type: "number", minimum: 1, maximum: 50 },
          minSim: { type: "number", minimum: 0.5, maximum: 0.99 },
        },
      },
    },
    {
      name: "graph.link",
      kind: "builtin",
      scope: "pod",
      description:
        "Create a typed relation between two entities via the governed relations.create path (checkPermissionOrPropose). May return a proposal. Returns { linked }.",
      parameters: {
        type: "object",
        required: ["fromEntityId", "toEntityId", "relationType"],
        properties: {
          fromEntityId: { type: "string", format: "uuid" },
          toEntityId: { type: "string", format: "uuid" },
          relationType: { type: "string" },
        },
      },
    },
    {
      name: "feed.read",
      kind: "builtin",
      scope: "pod",
      description:
        "READ a channel's messages (chronological). Resolve by explicit channelId or by subjectEntityId (most-recent bound channel). Channel visibility enforced through the access layer before any read. Returns { messages[], channelId }. Read-only.",
      parameters: {
        type: "object",
        properties: {
          channelId: { type: "string", format: "uuid" },
          subjectEntityId: { type: "string", format: "uuid" },
          limit: { type: "number", minimum: 1, maximum: 200 },
        },
      },
    },
    // ── Entity/document write + read half (Spine-2) ─────────────────────────
    {
      name: "entity.create",
      kind: "builtin",
      scope: "pod",
      intent: "capture_into_pod",
      description:
        "Create an entity via the governed entities.create path (checkPermissionOrPropose). May return a proposal. Returns the created entity or { status: 'proposed', proposalId }.",
      parameters: {
        type: "object",
        required: ["profileSlug", "title"],
        properties: {
          profileSlug: { type: "string" },
          title: { type: "string" },
          description: { type: "string" },
          properties: { type: "object" },
          workspaceId: { type: "string", format: "uuid" },
        },
      },
    },
    {
      name: "entity.update",
      kind: "builtin",
      scope: "pod",
      intent: "enrich_entity",
      description:
        "Update an entity via the governed entities.update path (checkPermissionOrPropose). May return a proposal. Returns the updated entity or { status: 'proposed', proposalId }.",
      parameters: {
        type: "object",
        required: ["entityId"],
        properties: {
          entityId: { type: "string", format: "uuid" },
          title: { type: "string" },
          description: { type: "string" },
          properties: { type: "object" },
        },
      },
    },
    {
      name: "playbook.update",
      kind: "builtin",
      scope: "pod",
      description:
        "REVISE an existing playbook via the governed playbooks.update path (checkPermissionOrPropose). Patch semantics: omit what you are not changing; stages/criteria/params REPLACE the list when sent. `params` entries are { name, type?, label?, required?, default?, options? } — `name`, not `key`; reference each in goalTemplate as {name} (a {{name}} or undeclared {name} is REFUSED). `subjectProfile` ({ profileSlug }) is validated against the live profiles and a dangling slug is REFUSED — this is the door that repairs a playbook pointing at a kind that no longer exists. Returns the updated playbook or { status: 'proposed', proposalId }.",
      parameters: {
        type: "object",
        required: ["playbookId"],
        properties: {
          playbookId: { type: "string", format: "uuid" },
          name: { type: "string" },
          description: { type: "string" },
          goalTemplate: { type: "string" },
          params: {
            type: "array",
            items: {
              type: "object",
              required: ["name"],
              properties: {
                name: { type: "string" },
                type: {
                  type: "string",
                  enum: ["text", "number", "entity", "choice", "boolean"],
                },
                label: { type: "string" },
                required: { type: "boolean" },
                options: { type: "array", items: { type: "string" } },
                default: {},
              },
            },
          },
          subjectProfile: { type: "object" },
          stages: { type: "array", items: { type: "object" } },
          criteria: { type: "array", items: { type: "object" } },
          status: {
            type: "string",
            enum: ["draft", "active", "paused", "archived"],
          },
          executor: {
            type: "string",
            enum: ["is-agent", "external-agent", "hybrid", "generate"],
          },
          reasoning: { type: "string" },
        },
      },
    },
    {
      name: "automation.update",
      kind: "builtin",
      scope: "pod",
      description:
        "REVISE an automation's DEFINITION via the governed automations.update path. Patch semantics: triggerConfig and flowDefinition REPLACE, metadata MERGES. A submitted flow is re-validated (a capability step naming a verb that does not resolve is refused) and an AI-authored automation must keep a valid metadata.dataContract. Does NOT change status — use automation.activate / automation.pause, which are the only paths that also compute nextRunAt for a cron trigger.",
      parameters: {
        type: "object",
        required: ["automationId"],
        properties: {
          automationId: { type: "string", format: "uuid" },
          name: { type: "string" },
          description: { type: "string" },
          triggerType: {
            type: "string",
            enum: ["event", "cron", "webhook", "manual"],
          },
          triggerConfig: { type: "object" },
          flowDefinition: {
            type: "object",
            properties: {
              nodes: { type: "array", items: { type: "object" } },
              edges: { type: "array", items: { type: "object" } },
            },
          },
          metadata: { type: "object" },
        },
      },
    },
    {
      name: "automation.activate",
      kind: "builtin",
      scope: "pod",
      description:
        "Switch a draft/paused automation ON via the governed automations.activate path. Computes nextRunAt for a cron trigger and clears errorMessage — the reason activation is NOT a status patch. An AGENT activation always PROPOSES (rung 2.09 automation/activate, unwidenable): { status: 'proposed', proposalId }. { status: 'already_active' } is a normal outcome, not an error.",
      parameters: {
        type: "object",
        required: ["automationId"],
        properties: {
          automationId: { type: "string", format: "uuid" },
        },
      },
    },
    {
      name: "automation.pause",
      kind: "builtin",
      scope: "pod",
      description:
        "Switch an active automation OFF via the governed automations.pause path (workspace-write gated on the automation's own workspace). De-escalation: stopping a misbehaving automation deliberately does not wait for review. Returns { status: 'paused' }.",
      parameters: {
        type: "object",
        required: ["automationId"],
        properties: {
          automationId: { type: "string", format: "uuid" },
        },
      },
    },
    {
      name: "automation.delete",
      kind: "builtin",
      scope: "pod",
      description:
        "DELETE an automation via the governed automations.delete path (workspace-write gated on the automation's own workspace). An AGENT delete always PROPOSES (automation/delete, a destructive floor no rule widens): { status: 'proposed', proposalId }; a person's delete returns { status: 'deleted' }. To only stop it, use automation.pause.",
      parameters: {
        type: "object",
        required: ["automationId"],
        properties: {
          automationId: { type: "string", format: "uuid" },
        },
      },
    },
    {
      name: "automation.archive",
      kind: "builtin",
      scope: "pod",
      description:
        "ARCHIVE an automation (it stops running; the row is kept) via the governed automations.archive path (workspace-write gated on the automation's own workspace). An AGENT archiving an automation it created that never ran applies at once: { status: 'archived', previousStatus }. Any other agent archive PROPOSES (automation/archive, a destructive floor): { status: 'proposed', proposalId }. A person archives directly. The way back: a person runs automation.activate.",
      parameters: {
        type: "object",
        required: ["automationId"],
        properties: {
          automationId: { type: "string", format: "uuid" },
        },
      },
    },
    {
      name: "view.update",
      kind: "builtin",
      scope: "pod",
      description:
        "REVISE a view's DEFINITION via views.update — name/description/scope/query/config/embeddedViewIds/type, with metadata MERGED. This is the door that VALIDATES: config is checked against the view type, an invalid renderer ref is refused, and only a workspace admin/owner may edit the workspace Home. It does NOT write board CONTENT — views.save is a different act (it uploads the snapshot, mints a document version and REPLACES metadata), and content is deliberately unreachable from a verb. Access is gated on the loaded view (assertViewAccess write); this door files no proposal.",
      parameters: {
        type: "object",
        required: ["viewId"],
        properties: {
          viewId: { type: "string", format: "uuid" },
          name: { type: "string" },
          description: { type: "string" },
          scopeProfileIds: {
            type: "array",
            items: { type: "string", format: "uuid" },
          },
          scopeMode: { type: "string", enum: ["explicit", "observed"] },
          query: { type: "object" },
          config: { type: "object" },
          embeddedViewIds: {
            type: "array",
            items: { type: "string", format: "uuid" },
          },
          metadata: { type: "object" },
          type: { type: "string" },
        },
      },
    },
    {
      name: "cell.update",
      kind: "builtin",
      scope: "pod",
      description:
        "Patch a cell instance's config via cellInstances.updateConfig. `config` REPLACES the stored config in full — read the instance first and send the whole object; there is no merge. Owner-scoped by the door (the UPDATE matches on id AND userId), so another member's placement is unreachable and surfaces as NOT_FOUND. Policy classifies cell/update as widenable (a config patch of an existing placement), unlike cell/create and cell/define which are floored.",
      parameters: {
        type: "object",
        required: ["cellInstanceId", "config"],
        properties: {
          cellInstanceId: { type: "string", format: "uuid" },
          config: { type: "object" },
        },
      },
    },
    {
      name: "playbook.archive",
      kind: "builtin",
      scope: "pod",
      description:
        "RETIRE a playbook via the governed playbooks.archive path. DESTRUCTIVE — rung 2.5 floors it, so an AGENT always gets { status: 'proposed', proposalId } and no governance rule can widen that. Use THIS rather than playbook.update with status 'archived': the update path reaches the gate as playbook/update, which the destructive floor does not match, so archiving through it would slip the floor.",
      parameters: {
        type: "object",
        required: ["playbookId"],
        properties: {
          playbookId: { type: "string", format: "uuid" },
          reasoning: { type: "string" },
        },
      },
    },
    {
      name: "skill.update_rule",
      kind: "builtin",
      scope: "pod",
      description:
        "REVISE a standing rule via skills.updateRule, which delegates to updateRuleGoverned — gated at { rule, update } with the acting agent attributed, so an agent edit returns { status: 'proposed', proposalId } and the approved rule stays in use until a person approves it. THREE-STATE fields: `expiresAt` and `sentence` each distinguish absent (leave alone) from null (clear/remove) from a value (set/replace); `automationIds` REPLACES the bound list. `draft: true` keeps the rule in draft, false/absent activates it.",
      parameters: {
        type: "object",
        required: ["ruleId", "intent", "scope"],
        properties: {
          ruleId: { type: "string", format: "uuid" },
          intent: { type: "string" },
          scope: {
            type: "object",
            required: ["kind"],
            properties: {
              kind: { type: "string", enum: ["pod", "workspace", "user"] },
              workspaceId: { type: "string", format: "uuid" },
              projectId: { type: "string", format: "uuid" },
            },
          },
          expiresAt: { type: "string" },
          factSkillId: { type: "string", format: "uuid" },
          automationIds: {
            type: "array",
            items: { type: "string", format: "uuid" },
          },
          sentence: { type: "object" },
          draft: { type: "boolean" },
        },
      },
    },
    {
      name: "profile.propose_retire",
      kind: "builtin",
      scope: "pod",
      description:
        "Propose RETIRING a kind or role via profiles.proposeRetire. This door has no execute branch at all — it files a PENDING retirement proposal unconditionally, for anyone — so the answer is always a review item, never a direct schema write. Requires an acting workspace (the profile is resolved through the caller's lens and the schema-write floor is editor+ on the loaded row). Hard deletion of a profile is deliberately NOT exposed.",
      parameters: {
        type: "object",
        required: ["profileId"],
        properties: {
          profileId: { type: "string", format: "uuid" },
          reason: { type: "string" },
        },
      },
    },
    {
      name: "pod_hygiene.propose_pack",
      kind: "builtin",
      scope: "pod",
      description:
        "File what your analysis of the pod found as ONE cleanup pack for the person to review item by item (a pending pod_hygiene/cleanup_pack, origin 'analysis'). It never applies anything and files under every verdict. Each item names an `action` (close_session, withdraw_ask, archive_automation, retire_profile, merge_entities, merge_playbooks, add_link, retire_agent, move_agent, widen_auto_approve, propose_reaction), its `subjectId` (the thing that changes: the session, the automation, the kind, the record that goes away in a merge, the link's source record, the agent), its `params` (merge_entities {winnerId, winnerName}; merge_playbooks {keepPlaybookId, keepName}; add_link {relationType, targetId, targetName}; widen_auto_approve {rule}; propose_reaction {profileRelationId, reaction}; none for the others), `qualifier` only for withdraw_ask (the ask's key), and your `analysis` {verdict: 'evidence' | 'inconclusive', claim: one sentence}. The pod measures every item again: one it cannot measure, or an action this pod cannot apply yet, comes back in `refused` with its reason; one already open in a pack, kept, accepted or recently refused comes back in `suppressed`. A pack holds at most 30 items to judge (15 for a merge or another heavy action, 30 for add_link); the rest come back in `truncated` with their refs in `cutRefs`, in the order you sent them, so send the strongest first and file the rest in the next pack. Answer: { status: 'proposed', proposalId, filed, refused, suppressed, truncated, cutRefs } or { status: 'nothing_to_file', refused, suppressed }. Only the pod owner or an admin, or an agent acting for one.",
      parameters: {
        type: "object",
        required: ["items"],
        properties: {
          items: {
            type: "array",
            minItems: 1,
            maxItems: 100,
            items: {
              type: "object",
              required: ["action", "subjectId", "analysis"],
              properties: {
                action: {
                  type: "string",
                  enum: [
                    "close_session",
                    "withdraw_ask",
                    "archive_automation",
                    "retire_profile",
                    "merge_entities",
                    "merge_playbooks",
                    "add_link",
                    "retire_agent",
                    "move_agent",
                    "widen_auto_approve",
                    "propose_reaction",
                  ],
                },
                subjectId: { type: "string" },
                qualifier: { type: "string" },
                params: { type: "object" },
                analysis: {
                  type: "object",
                  required: ["verdict", "claim"],
                  properties: {
                    verdict: {
                      type: "string",
                      enum: ["evidence", "inconclusive"],
                    },
                    claim: { type: "string", maxLength: 500 },
                  },
                },
              },
            },
          },
          sessionId: {
            type: "string",
            format: "uuid",
            description: "The session the analysis ran in.",
          },
        },
      },
    },
    {
      name: "property_def.propose_retire",
      kind: "builtin",
      scope: "pod",
      description:
        "Propose RETIRING a field (a property definition) via propertyDefs.proposeRetire — including global and base fields no other door can remove. Like profile.propose_retire it has no execute branch: it files a PENDING retirement proposal unconditionally, for anyone, or is REFUSED while the field still holds values (move or clear them first; no data migration is offered). Authority is read from the field's own row: a space overlay needs editor+ of that space, a kind's base field needs that kind's schema writer, a global field needs a pod admin. On approval the definition is deleted.",
      parameters: {
        type: "object",
        required: ["propertyDefId"],
        properties: {
          propertyDefId: { type: "string", format: "uuid" },
          reason: { type: "string" },
        },
      },
    },
    {
      name: "entity.delete",
      kind: "builtin",
      scope: "pod",
      description:
        "Soft-delete an entity via the governed entities.delete path (checkPermissionOrPropose). DESTRUCTIVE — always PROPOSES for a non-owner agent. Returns the deletion result or { status: 'proposed', proposalId }. Never hard-deletes.",
      parameters: {
        type: "object",
        required: ["entityId"],
        properties: {
          entityId: { type: "string", format: "uuid" },
        },
      },
    },
    {
      name: "document.create",
      kind: "builtin",
      scope: "pod",
      intent: "capture_into_pod",
      description:
        "Create a document in the acting workspace via the governed documents.create path.",
      parameters: {
        type: "object",
        required: ["title"],
        properties: {
          title: { type: "string" },
          content: { type: "string" },
        },
      },
    },
    {
      name: "document.update",
      kind: "builtin",
      scope: "pod",
      description:
        "Edit a document through the document patch door: `content` replaces the body, `title` renames it, `ops` are the patch ops (upsert_section, replace_text, append, insert_embed…). A person's section and every embed are kept; governed like synap_update_document.",
      parameters: {
        type: "object",
        required: ["documentId"],
        properties: {
          documentId: { type: "string" },
          content: { type: "string" },
          title: { type: "string" },
          ops: { type: "array", items: { type: "object" } },
          baseRevision: { type: "number" },
          allowRemovingEmbeds: { type: "boolean" },
        },
      },
    },
    {
      name: "document.read",
      kind: "builtin",
      scope: "pod",
      description:
        "READ a document's metadata by id, scoped to the caller's floor. Returns { document }. Read-only.",
      parameters: {
        type: "object",
        required: ["documentId"],
        properties: {
          documentId: { type: "string" },
        },
      },
    },
    {
      name: "document.freeze_charts",
      kind: "builtin",
      scope: "pod",
      description:
        "Turn every LIVE chart embed (:::synap-cell{cellKey=\"chart-*\"} with query props, no data) in `markdown` into a SNAPSHOT: runs each chart's own live query (entities.list, 500 rows, the caller's floor in the acting workspace), shapes it with the same shaper the browser chart uses, and writes `data` + `capturedAt` into its props, keeping the query keys so a reader can Make live. A chart whose read FAILS stays live and is reported in `diagnostics` (freeze_failed); zero rows is a valid empty snapshot. Returns { markdown, frozen, diagnostics }. Read-only (returns markdown, writes nothing).",
      parameters: {
        type: "object",
        required: ["markdown"],
        properties: {
          markdown: {
            type: "string",
            description:
              "The document body whose live chart embeds should be frozen.",
          },
        },
      },
    },
    {
      name: "document.stamp_diagnostics",
      kind: "builtin",
      scope: "pod",
      description:
        "Record RUN-TIME diagnostics (code `freeze_failed`: a chart the report flow had to leave live) on a document the caller owns, in the document's diagnostics stamp for its current revision (content diagnostics are re-checked beside them). Returns { status: stamped | nothing_to_stamp | no_document | moved | not_checked }. Writes only the advisory stamp.",
      parameters: {
        type: "object",
        required: ["items"],
        properties: {
          documentId: {
            type: "string",
            description:
              "The document to annotate (e.g. create-report's output.documentId).",
          },
          items: {
            type: "array",
            description:
              "Run-time diagnostics, e.g. document.freeze_charts output.diagnostics.",
            items: { type: "object" },
          },
        },
      },
    },
    {
      name: "lens.page",
      kind: "builtin",
      scope: "pod",
      description:
        "Read a lens page WHOLE at a scope, exactly as the lens widgets read it (signals.list with lens 'page', the caller's floor): Needs you, Proposed, Happening, Produced, Happened, plus the status banner. Scope = the narrowing axes, each ANDed: workspaceId (optionally with projectId), projectId, trackId, sessionId; none = the whole pod. A document refresher reads it to ground the sections it rewrites (lens.page, then ai.generate, then document.update upsert_section). Read-only.",
      parameters: {
        type: "object",
        properties: {
          workspaceId: { type: "string", format: "uuid" },
          projectId: { type: "string", format: "uuid" },
          trackId: { type: "string", format: "uuid" },
          sessionId: { type: "string", format: "uuid" },
          since: {
            type: "string",
            format: "date-time",
            description:
              "Happened from this instant; absent = the whole history.",
          },
        },
      },
    },
    {
      name: "measure.check",
      kind: "builtin",
      scope: "pod",
      // No intent fits a pod-internal count: reached by name, from a
      // capability criterion (INTENTIONALLY_UNROUTABLE in the
      // intent-reachability tripwire).
      description:
        "Measure a KPI: run one read op as the caller in the run's space (with trackId: across every space of the goal's project) and compare its count with a bar. op: entities.list (things of a kind: total) | lifecycle.board (a kind's status column: its count, else live) | lifecycle.throughput (things that reached done over the period) | attention.count (what needs the person) | entities.aggregate (one number of a kind's number field: params.field and params.fn sum, avg, min, max or latest; a record with no number makes it unmeasured; or params.fn count, no field needed: how many records match its statuses, filters and dates, each once). params: the op's own (profileSlug, column, windowDays, bucket, count, field, fn, statuses, dateField, trackId...). filters (entities.list, lifecycle.board, lifecycle.throughput, entities.aggregate): only the records that match, the entity list's filters ([{ field: 'properties.client', operator: 'equals', value }]); a secret field is refused. period (lifecycle.board, entities.aggregate): week | month | quarter | year, counted from the period's start in the goal owner's time zone (never with windowDays). reduce (lifecycle.throughput): sum (default) or min, the lowest bucket, so gte N means every bucket reached N; with a reduce the running bucket is left out unless countCurrent is true. Put it on a capability criterion: check { kind: 'capability', capability: 'measure.check', params: { op, params, threshold, comparator } }. Returns { passed, detail: { value, threshold, comparator, op } }. Read-only.",
      parameters: {
        type: "object",
        required: ["op", "threshold"],
        properties: {
          op: {
            type: "string",
            enum: [
              "entities.list",
              "lifecycle.board",
              "lifecycle.throughput",
              "attention.count",
              "entities.aggregate",
            ],
          },
          params: {
            type: "object",
            description:
              "The op's own params (never the space), e.g. { profileSlug: 'deal', column: 'won' }.",
          },
          filters: {
            type: "array",
            maxItems: 10,
            items: { type: "object" },
            description:
              "entities.list, lifecycle.board, lifecycle.throughput and entities.aggregate: count only the records that match, the entity list's filters, e.g. [{ field: 'properties.practice', operator: 'equals', value: 'Run' }]. ANDed under the reader's floor; a secret field is refused; a board takes no status filter (use params.column).",
          },
          period: {
            type: "string",
            enum: ["week", "month", "quarter", "year"],
            description:
              "lifecycle.board and entities.aggregate: count only from the start of this calendar period (this week from Monday, this month, quarter, calendar year), in the goal owner's time zone. A new period starts at 0. Never with params.windowDays.",
          },
          reduce: {
            type: "string",
            enum: ["sum", "min"],
            description:
              "lifecycle.throughput: what its buckets make. sum (default) adds them; min is the lowest, so gte N means every bucket reached N (N times a week, so many weeks in a row). The running bucket is left out unless countCurrent is true.",
          },
          countCurrent: {
            type: "boolean",
            description:
              "With a reduce: count the bucket still running too. Default false.",
          },
          threshold: { type: "number" },
          comparator: {
            type: "string",
            enum: ["gte", "lte", "eq", "gt", "lt"],
            description: "Default gte (at least).",
          },
        },
      },
    },
    // ── Kind + Facets (roles) — attach/detach/list over the one facet door ──
    {
      name: "entity_facet.attach",
      kind: "builtin",
      scope: "pod",
      description:
        "Attach a ROLE (role-profile) to an entity via the governed entities.attachFacet door (checkPermissionOrPropose). A role — client/partner/investor/… — is a facet, never its own entity. May return a proposal. Returns the facet or { status: 'proposed', proposalId }.",
      parameters: {
        type: "object",
        required: ["entityId", "facetSlug"],
        properties: {
          entityId: { type: "string", format: "uuid" },
          facetSlug: { type: "string" },
          properties: { type: "object" },
          workspaceId: { type: "string", format: "uuid" },
          contextEntityId: { type: "string", format: "uuid" },
        },
      },
    },
    {
      name: "entity_facet.update",
      kind: "builtin",
      scope: "pod",
      description:
        "Update a role-facet's status/properties via the governed entities.updateFacet door (checkPermissionOrPropose). Target the facet by its id OR by (entityId + facetSlug) — the slug resolves to the entity's live facet. May return a proposal. Returns the facet or { status: 'proposed', proposalId }.",
      parameters: {
        type: "object",
        properties: {
          facetId: { type: "string", format: "uuid" },
          entityId: { type: "string", format: "uuid" },
          facetSlug: { type: "string" },
          status: { type: "string" },
          properties: { type: "object" },
          workspaceId: { type: "string", format: "uuid" },
        },
      },
    },
    {
      name: "entity_facet.detach",
      kind: "builtin",
      scope: "pod",
      description:
        "Detach (soft-delete) a role-facet via the governed entities.detachFacet door (checkPermissionOrPropose). Target by its id OR by (entityId + facetSlug) — the slug resolves to the entity's live facet (a no-op when none is live). May return a proposal. Never deletes the entity — only the role-facet.",
      parameters: {
        type: "object",
        properties: {
          facetId: { type: "string", format: "uuid" },
          entityId: { type: "string", format: "uuid" },
          facetSlug: { type: "string" },
        },
      },
    },
    {
      name: "entity_facet.list",
      kind: "builtin",
      scope: "pod",
      description:
        "READ an entity's live facets (roles), scoped to the caller's floor. Returns { facets[], count }. Read-only.",
      parameters: {
        type: "object",
        required: ["entityId"],
        properties: {
          entityId: { type: "string", format: "uuid" },
          workspaceId: { type: "string", format: "uuid" },
        },
      },
    },
    // ── Tool demand — a tool the user needs that Synap cannot connect yet ────
    {
      name: "tool.request",
      kind: "builtin",
      scope: "pod",
      intent: "connect_account",
      description:
        "Record that the user needs a TOOL (an app or service) Synap cannot connect yet — call it after market.search finds nothing for that tool, or when you are blocked for lack of it. One deduped tool request per tool name (a repeat is a no-op); an agent call is proposed for the user's review. Returns { status: created|updated|proposed|already-recorded|invalid-name|refused, normalizedKey, entityId, proposalId? }.",
      parameters: {
        type: "object",
        required: ["toolName"],
        properties: {
          toolName: { type: "string" },
          source: {
            type: "string",
            enum: ["market_search_miss", "blocked_agent"],
          },
        },
        additionalProperties: false,
      },
    },
    // ── Hosted verbs — a recipe of a tool installed on a computer ───────────
    {
      name: "computer.run_recipe",
      kind: "builtin",
      scope: "pod",
      intent: null,
      description:
        "Run one recipe of a tool INSTALLED on one of the person's computers (media-ffmpeg's loudness-normalize, reframe-crop, …), on that computer, with nobody at the keyboard. `capability` is the tool's key, `recipe` the recipe's name (the tool's approved recipes; an unknown name is refused with the list), `params` its values: a `file` param takes a pod file id (a file entity you can read), an `output` param a bare file name with an extension (\"voice-loud.m4a\"). `computer` names one (\"mac\", its name or id); omitted, the one where the tool is installed and checked. Never sent to a computer where the tool is missing or failed its check: that is refused with the next step (synap_request_installation). QUEUES the run: returns { status: 'queued', hostJobId, computer, recipe }; the run's log and files land on that host job and in the asking session's room. The files are the person's, in the run's space. A READ recipe (one that declares effect read) is waited for up to 10 s: { status: 'done', output (what it printed, JSON when it printed JSON), timing }, or the queued answer with stillRunning: true.",
      parameters: {
        type: "object",
        required: ["capability", "recipe"],
        properties: {
          capability: { type: "string" },
          recipe: { type: "string" },
          params: { type: "object" },
          computer: { type: "string" },
        },
        additionalProperties: false,
      },
    },
    // ── Marketplace (Wave 3b) — search/install over cp_catalog_cache ────────
    {
      name: "market.search",
      kind: "builtin",
      scope: "pod",
      // DECLARED none (not omitted): it searches Synap's catalog, not an outside
      // corpus, and `null` makes the applier clear the `search_external` it
      // carried on pods seeded before (an omitted intent is left alone).
      intent: null,
      description:
        "Search the Control-Plane marketplace catalog (capabilities, automations, workspace templates, cells, skills, views) — the pod-local cache, never a live CP fetch. Use this AFTER list_capabilities finds nothing installed. Agents must send kind:template not kind:workspace. Returns { entries[] } with an honest `installed` flag per entry (undefined when not cheaply checkable) or, on zero hits, a message pointing to tool.request for a missing tool. A capability entry says where it runs (`runsOn`: pod, computer); one that runs on a computer adds its `systems`, `licence` and `computers` (each of the person's computers with `canInstall`, or `why` not): ask for it with synap_request_installation. Read-only.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string" },
          kind: {
            type: "string",
            enum: [
              "capability",
              "automation",
              "template",
              "cell",
              "skill",
              "view",
            ],
          },
          limit: { type: "number", minimum: 1, maximum: 50 },
          // One catalog source by id (`synap`, or one a pod admin added).
          // Omitted: Synap's catalog plus trusted sources open to agents.
          source: { type: "string", minLength: 1, maxLength: 100 },
        },
      },
    },
    // ── Read one link — the agent's door onto `readUrl` ─────────────────────
    {
      name: "web.read",
      kind: "builtin",
      scope: "pod",
      intent: "read_webpage",
      description:
        "Read one web page or post into clean text + metadata + media, through the pod's one link reader. " +
        "Use when: the user gives a link, or you need a search result in full. " +
        "Don't use when: filling entity fields from a page (capture it), or to click, log in or post (no verb does that). " +
        `Cost: free with the pod's built-in reader (any public article, and ${BUILTIN_SITE_NAMES}); an installed reader (e.g. one on the user's own account for Instagram) runs ONLY when you name it in \`reader\`, and then through that reader's own approval. ` +
        "Returns { read: { status: ok|partial|blocked|failed, via, title, text, media, blocked? }, offers[] }. `blocked` is a wall, not an empty page: tell the user blocked.reason and offer blocked.nextStep (install/enable/connect a reader from `offers`, open it in their browser, attach the file) — never retry blindly. `failed` may be retried later. " +
        'Args: url (required, http/https); reader (optional: an offers[].readerId — "builtin" or a reader verb id; omitted = the built-in reader).',
      parameters: {
        type: "object",
        required: ["url"],
        properties: {
          url: { type: "string" },
          reader: { type: "string" },
        },
      },
    },
    // ── Search the web — the agent's door onto `searchWeb` ───────────────────
    {
      name: "web.search",
      kind: "builtin",
      scope: "pod",
      intent: "search_web",
      description:
        "Search the web through a search provider installed on this pod on the person's own key (e.g. Exa, or any verb declaring search_web), run through that provider's own approval and recorded with its cost. " +
        "Use when: you need pages you do not have a link for yet; then read one in full with web.read. " +
        "Don't use when: you have the link (web.read), or you are searching the user's own notes, files or mail (their own verbs). " +
        "Omit `provider` to search with the one installed; when several are, name one in `provider` (a verbId from providers[]). " +
        "Returns { search: { status: ok|blocked|failed, provider?, result?, reason?, nextStep?, detail?, error?, install?[]: { slug, name, verbs, hint } }, providers[]: { verbId, capabilityName, ready } }. " +
        '`blocked` means nothing ran: no_provider (name one of providers[], or offer to install one of search.install[] on the person\'s own key with market.install({ slug, kind: "capability" })), not_enabled (offer to enable it), awaiting_review. Never retry blindly. ' +
        "Args: query (required); provider (optional: a providers[].verbId).",
      parameters: {
        type: "object",
        required: ["query"],
        properties: {
          query: { type: "string" },
          provider: { type: "string" },
        },
      },
    },
    // ── Search inside a library — the verb form of synap_search_library ─────
    {
      name: "library.search",
      kind: "builtin",
      scope: "pod",
      intent: "search_library",
      description:
        'Search INSIDE a library: items of one kind (sounds, snippets, brand assets…) held by an entity wearing the library role, or the Personal library (library "personal": what the person kept). The same search as the MCP tool synap_search_library, for playbooks and run_capability. ' +
        "Use when: you look for an item in a library you found with find (catalog libraries) or ask's libraries pointer. Don't use when: you look for anything else in the pod (ask). " +
        "A library on a computer is searched there by its read recipe (library-search), waited for up to 10 s; past that the library answers searched:false with a hostJobId: call again with that hostJobId for its rows. " +
        "Returns { libraries[]: { id, title, storage, searched, reason? }, rows[]: { key, itemId?, title, kind, values, why, score, library, location: { open | url | path }, licence? }, count }. " +
        'Args: library (an id, or "personal") or kind (every library of that item kind); query (words); filters ([{field, operator, value}], the item fields); limit (1-50, default 10); hostJobId (a pending computer search).',
      parameters: {
        type: "object",
        properties: {
          library: { type: "string" },
          kind: { type: "string" },
          query: { type: "string" },
          filters: { type: "array", items: { type: "object" } },
          limit: { type: "number" },
          hostJobId: { type: "string" },
        },
      },
    },
    // ── Add to a library — the write door of a library ─────────────────────
    {
      name: "library.add",
      kind: "builtin",
      scope: "pod",
      // DECLARED none: no member of the intent vocabulary means "add an item
      // to a library" (L2 of the library-recording wave; the founder may add
      // one later, which is a vocabulary change on both sides).
      intent: null,
      description:
        "Add ONE item to a library (an entity wearing the library role). A write: an agent's call is a proposal the person approves. " +
        "You must be able to edit the library (its owner, an editor of its space). " +
        "A library on a computer: `path` names a file already on that computer, relative to _incoming/ under the library's location (no .., no absolute path, no backslash, no leading -); its engine's write recipe (the role's addVerb, default library-add; it must declare answer: json) indexes it there with `meta` (an object of values the engine records; screenlib requires startedAt). " +
        "Or `source: { fileId }` names a POD file instead: the computer's runner downloads it and the recipe receives it as its `file` param (type file); with `temporary: true` (your own file) the pod deletes it once the engine confirmed the add, keeps it if the add failed, and deletes it after 7 days anyway (at most 100 files / 20 GB of yours in flight). The door waits up to 10 s; past that it answers added:false with a hostJobId: read it with library.add_status. " +
        "A library in the pod: `itemId` names an entity you can read, of the library's item kind; it becomes part_of the library (store a file first with store_file). A provider library is not added to here. " +
        "An add that did not happen (the recipe failed, the engine refused, the computer sent no answer, the library or its tool is not ready) is refused with why; added:false is only still running (hostJobId), already held by the engine, or a link waiting for review. " +
        "Returns { added, library: { id, title, storage, itemCount, indexedAt }, row? (the engine's row: key, title, kind, values, location: { path }), itemId?, hostJobId?, reason? (when added is false) }. " +
        "Args: library (an id from find, catalog libraries); path or source + meta (computer) or itemId (pod).",
      parameters: {
        type: "object",
        required: ["library"],
        properties: {
          library: { type: "string" },
          path: { type: "string" },
          source: {
            type: "object",
            properties: {
              path: { type: "string" },
              fileId: { type: "string" },
              temporary: { type: "boolean" },
            },
            additionalProperties: false,
          },
          meta: { type: "object" },
          itemId: { type: "string" },
        },
        additionalProperties: false,
      },
    },
    {
      name: "library.add_status",
      kind: "builtin",
      scope: "pod",
      intent: null,
      description:
        "Read an add to a computer library that was still running when library.add answered (added:false with a hostJobId). Reads only: your own add, of that library. " +
        "Returns the same answer library.add gives once it is done: { added, library, row?, hostJobId, reason? }; still running: added:false, read again in a few seconds. " +
        "Args: library, hostJobId (both required).",
      parameters: {
        type: "object",
        required: ["library", "hostJobId"],
        properties: {
          library: { type: "string" },
          hostJobId: { type: "string" },
        },
        additionalProperties: false,
      },
    },
    // ── Read a public JSON API on an allowed host ────────────────────────────
    {
      name: "http.get_json",
      kind: "builtin",
      scope: "pod",
      intent: "fetch_record",
      description:
        "GET a public JSON API that needs no key (open data: company registers, public records) and return the parsed JSON. " +
        "Only hosts on the pod's allow-list, https only, public addresses only, on every redirect too; no credentials or cookies are sent. " +
        "Use when: an open API answers what you need. Don't use when: you read a web page (web.read), or the API needs a key (install its tool). " +
        "A host not on the list is refused with what to do: ask for it with http.allow_host, which files a proposal the person approves. " +
        "Returns { status: ok, url, contentType, bytes, truncated, json } (json is cut with a marker past about 60,000 characters) or { status: refused, reason, message, allowedHosts? }. " +
        "Args: url (required, https); query (optional: name → value, added to the URL); headers (optional: Accept, Accept-Language only).",
      parameters: {
        type: "object",
        required: ["url"],
        properties: {
          url: { type: "string" },
          query: { type: "object", additionalProperties: true },
          headers: { type: "object", additionalProperties: true },
        },
      },
    },
    {
      name: "http.allow_host",
      kind: "builtin",
      scope: "pod",
      // An agent never adds a host itself: no rule or grant runs this verb on
      // its own, so an agent's run is always a proposal the person approves.
      metadata: { proposeOnly: true },
      description:
        "Ask to add a host to the pod's allow-list for http.get_json (e.g. recherche-entreprises.api.gouv.fr). " +
        "For an agent this ALWAYS files a proposal the person approves; it never adds the host itself. A pod admin's own run adds it at once. " +
        "Returns { status: allowed, host, alreadyAllowed } once applied. Args: host (required: the name only, no scheme, port or path); reason (optional: why it is needed, shown on the proposal and kept with the host).",
      parameters: {
        type: "object",
        required: ["host"],
        properties: {
          host: {
            type: "string",
            description:
              "The host name to allow, the name only (no https://, port or path), e.g. recherche-entreprises.api.gouv.fr.",
          },
          reason: {
            type: "string",
            description:
              "Why it is needed: shown to the person who approves, and kept with the host on the pod's list.",
          },
        },
      },
    },
    // ── Close an AI report on the Control Plane by its merged PR ─────────────
    {
      name: "agent_report.mark_fixed",
      kind: "builtin",
      scope: "pod",
      // No member of the intent vocabulary means "close a report on the CP".
      intent: null,
      // An agent never closes a report itself: its run is always a proposal
      // the person approves, re-run as that person.
      metadata: { proposeOnly: true },
      description:
        "Close the Control Plane AI report behind a finding, naming the merged Synap-core/backend PR that fixed it; the CP replies to the reporting agent and resolves the report. " +
        "Only the operator's pod, run by a pod admin: for an agent this ALWAYS files a proposal the person approves. " +
        "The report id is read from the finding (cpTicketId), and the PR must already be recorded as an output (ref.url) on a session whose subject is that finding; otherwise it is refused with what is missing. " +
        "Returns { status: fixed, reportId, pr, url, mergedAt, resolved, repliedOnly }. Args: findingId (required), pr (required: the PR number).",
      parameters: {
        type: "object",
        required: ["findingId", "pr"],
        properties: {
          findingId: {
            type: "string",
            description:
              "The finding entity whose AI report is closed (it carries the report id as cpTicketId).",
          },
          pr: {
            type: "integer",
            description:
              "The merged Synap-core/backend PR number, as recorded on the finding's session.",
          },
        },
        additionalProperties: false,
      },
    },
    // ── Hand out the next number of a shared series, once ────────────────────
    {
      name: "number.claim",
      kind: "builtin",
      scope: "pod",
      // No member of the intent vocabulary means "reserve a number".
      intent: null,
      description:
        "Claim the next number of a shared series, handed out once: two workers asking at the same moment get two different numbers. " +
        "Use when: work running in parallel takes numbers from one sequence (a database migration number, a contract number, a package version). Claim BEFORE writing the number anywhere. Don't use when: nobody else can take the number. " +
        "Asking again with the same `for` gives the same number back (alreadyClaimed: true) until `floor` has reached it, then a new one. A number is never given back: an unused claim leaves a gap. " +
        "The series is pod-wide and created by its first claim: firstInSeries: true on a series you expected to exist means its name is misspelled. " +
        "Returns { status: claimed, series, for, value, alreadyClaimed, firstInSeries }. " +
        "Args: series (required), for (required), floor (required), bump (versions only, required for them).",
      parameters: {
        type: "object",
        required: ["series", "for", "floor"],
        properties: {
          series: {
            type: "string",
            description:
              "What is numbered, as <where>:<what>, spelled the same by everyone, e.g. acme/api:migration or npm:@acme/ui.",
          },
          for: {
            type: "string",
            description:
              "The one piece of work that will use the number, unique to it: its branch name, with the file when it takes several numbers. Two works that send the same text get the same number.",
          },
          floor: {
            type: "string",
            description:
              "The highest number in use where the numbers land, read just now: 0574 (the answer is padded the same way) or 1.10.0.",
          },
          bump: {
            type: "string",
            enum: ["major", "minor", "patch"],
            description: "Versions only: which part goes up.",
          },
        },
      },
    },
    {
      name: "inbound_source.connect",
      kind: "builtin",
      scope: "pod",
      description:
        "Connect a space's inbound webhook source to the sender that posts to it, so the pod creates the source (or replaces its secret) and hands its URL and secret to the host itself. host vercel (default; a site's contact form): sets the URL (Config) and the secret (Secret, write-only) as environment variables on the Vercel project, and redeploys production; args project, urlEnvKey, secretEnvKey (required), teamId, target, redeploy. host github: creates an organization webhook on the GitHub organization `org` sending `events` (GitHub's event names, '*' = every event) to the source's URL, signed with its secret, or updates the hook already posting to that URL (never a second one), then pings it; args org, events (required). ALWAYS files a proposal `webhook/inbound_source.connect`, for anyone, and does nothing else; a pod admin approves it on the console. The secret goes from the pod to the host directly: no agent or person ever sees it, so never ask a person to paste one. Checked before filing: PUBLIC_URL set, the host's capability installed and enabled for the whole pod (vercel; github-webhooks for GitHub), the host's target found (the Vercel project; the GitHub organization's webhooks readable), and no same-named source unless replaceExistingSecret. Returns { status: 'proposed', proposalId } or { success: false, error } naming the fix.",
      parameters: {
        type: "object",
        required: ["name"],
        properties: {
          workspaceId: { type: "string", format: "uuid" },
          name: { type: "string" },
          host: { type: "string", enum: ["vercel", "github"] },
          project: { type: "string" },
          teamId: { type: "string" },
          urlEnvKey: { type: "string" },
          secretEnvKey: { type: "string" },
          target: {
            type: "string",
            enum: ["production", "preview", "development"],
          },
          redeploy: { type: "boolean" },
          org: { type: "string" },
          events: { type: "array", items: { type: "string" } },
          replaceExistingSecret: { type: "boolean" },
          reasoning: { type: "string" },
        },
      },
    },
    {
      name: "market.install",
      kind: "builtin",
      scope: "pod",
      intent: "connect_account",
      description:
        "Install a marketplace entry found via market.search. An agent-initiated install ALWAYS creates a reviewable capability.install proposal (never auto-provisions); an operator call installs directly. Tier-gated (fails early if the pod's plan doesn't cover it). Returns { status: 'installed', result } or { status: 'proposed', proposalId, reviewUrl }.",
      parameters: {
        type: "object",
        required: ["slug", "kind"],
        properties: {
          slug: { type: "string" },
          kind: {
            type: "string",
            enum: [
              "capability",
              "automation",
              "template",
              "cell",
              "skill",
              "view",
            ],
          },
          version: { type: "string" },
          params: { type: "object" },
          // Stamp uses-edges / seed filing onto an EXISTING project. The
          // handler accepts both, so both are advertised — an accepted-but-
          // unadvertised param is the exact undiscoverable state this catalog
          // exists to prevent. Agents must pass projectId (gravity);
          // projectName alone is refused for agent-initiated installs.
          projectId: { type: "string", format: "uuid" },
          projectName: { type: "string" },
          // RC4 payload-in: the already-resolved package definition, so a
          // private package installs without the unauthenticated by-slug CP
          // fetch (which 404s for private). Advertised because the handler
          // already ACCEPTS it — an accepted-but-unadvertised param is the
          // exact undiscoverable state this catalog exists to prevent.
          definition: { type: "object" },
          // The catalog source id (`synap`, or one a pod admin added) that
          // market.search returned. Omitted: Synap's catalog — a bare slug
          // never installs from another source.
          source: { type: "string", minLength: 1, maxLength: 100 },
        },
      },
    },
    {
      name: "market.scaffold",
      kind: "builtin",
      scope: "pod",
      description:
        "Author a NEW marketplace package: generate its skeleton and SAVE it on the pod as a draft `document` entity you can open and edit (the CLI equivalent writes a file to disk, which an agent door cannot). category defaults to 'workspace' (a workspace template); cell/view/workflow/capability/skill produce a standalone package file. A capability that calls an outside service: pass auth: 'api-key' for a key kept in the pod's vault; for OAuth through Nango or an MCP server, and for what the person must do, load_skill('system/synap-market/connect-a-capability') first. Goes through the governed entities.create door, so an agent call may come back { status: 'proposed' } — that is SUCCESS, it is queued for review. Pass projectId to file it into a project, or omit it and the door resolves one. Returns { status, entityId, url, proposalId?, slug, category, fileName, summary, connect? } — NOT the definition body; open the url to edit it, then `synap market validate` / `synap market publish`.",
      parameters: {
        type: "object",
        required: ["slug"],
        properties: {
          slug: { type: "string" },
          category: {
            type: "string",
            enum: [
              "workspace",
              "cell",
              "view",
              "workflow",
              "capability",
              "skill",
            ],
          },
          auth: { type: "string", enum: ["none", "api-key"] },
          workspaceId: { type: "string", format: "uuid" },
          projectId: { type: "string", format: "uuid" },
        },
        additionalProperties: false,
      },
    },
    {
      name: "connector.health_check",
      kind: "builtin",
      scope: "pod",
      description:
        "Probe a connector for a provider and, if its OAuth connection is dead (refresh token expired / never connected), emit the operator reconnect nudge (in-app + Discord, deduped per cooldown). A healthy connector is a no-op. Lets a config feed nudge instead of going silently dead on an expired token. Read-only w.r.t. graph data (emits only operator notices): auto-runs inside a cron automation. Returns { unhealthy, nudged, error? }.",
      parameters: {
        type: "object",
        required: ["provider", "connectorName", "reconnectHint", "probeVerbId"],
        properties: {
          provider: { type: "string" },
          connectorName: { type: "string" },
          reconnectHint: { type: "string" },
          probeVerbId: { type: "string" },
          probeParameters: { type: "object" },
          connectionId: { type: "string" },
        },
      },
    },
    {
      name: "capability.rotate_key",
      kind: "builtin",
      scope: "pod",
      description:
        "REPLACE the key an installed capability's tools use. First ask the person for the new key with a session ask { mode: 'provide', provide: { kind: 'secret', name } } — never in chat — and pass the vault://<id> their answer gives you as vaultRef. The pod copies it into the key the tools already point at (in place: every tool keeps its reference) and removes the handed-over secret, so exactly one key remains. capabilityId = the capability's containerId (synap_list_capabilities). credentialId only when its tools use more than one key. Refused when that secret was not handed to you or already belongs to another capability. Returns { status: 'rotated' | 'unchanged', credential }.",
      parameters: {
        type: "object",
        required: ["capabilityId", "vaultRef"],
        properties: {
          capabilityId: { type: "string", format: "uuid" },
          vaultRef: { type: "string" },
          credentialId: { type: "string", format: "uuid" },
        },
      },
    },
    {
      name: "channel.ingest",
      kind: "builtin",
      scope: "pod",
      intent: "capture_into_pod",
      description:
        "Record a GENERIC inbound message onto its external channel via the shared inbound sink (resolve-or-create the channel, dedup-insert the message, emit external_message.received). Provider-agnostic — every field is a parameter, so provider ingest can be composed as config/automation from outside the pod. Two exclusive modes: SINGLE (text + idempotencySeed) for one message, or BATCH (messages[] + messageMap) for a whole thread in one call — for automations that cannot loop per-message; messageMap gives the dot-paths into each raw row. WRITE: flows through the full capability gate (an owner-run automation passes straight through). Returns { channelId, contextObjectId, inboundHash, created } (created=false on a duplicate delivery).",
      parameters: {
        type: "object",
        required: ["provider", "externalId"],
        properties: {
          provider: { type: "string" },
          externalId: { type: "string" },
          text: {
            type: "string",
            description:
              "Message body (SINGLE mode). Requires idempotencySeed.",
          },
          idempotencySeed: {
            type: "string",
            description: "Stable per-message idempotency seed (SINGLE mode).",
          },
          messages: {
            type: "array",
            description:
              "Raw message rows (e.g. a thread's messages[] from a list verb) — BATCH mode. Requires messageMap.",
          },
          messageMap: {
            type: "object",
            description:
              "Dot-paths locating each field inside a messages[] row (BATCH mode): { text, id, sentAt?, participant?, participantExternalId?, isOutbound? }. text and id are required.",
          },
          participant: { type: "string" },
          participantExternalId: { type: "string" },
          accountExternalId: { type: "string" },
          title: { type: "string" },
          sentAt: { type: "string" },
          workspaceId: { type: "string", format: "uuid" },
          suppressSideEffects: {
            type: "boolean",
            description:
              "When true, skip the per-message external_message.received event (channel resolve + dedup still run). Use for a historical backfill so replaying a thread doesn't fan out through webhook/automation reactors. Defaults to false.",
          },
        },
      },
    },
    {
      name: "messaging.send",
      kind: "builtin",
      scope: "pod",
      intent: "send_message",
      description:
        "Write to a person. The channel IS the conversation: give `to` (the person or company, an entity id) and the text, and the message goes into that person's channel on the tool (`provider`) and account (`accountId`, from messaging.accounts) — the channel is opened at the first draft if there is none yet. Or give `channelId` for a conversation you already have. Exactly one of to / channelId. A send that needs review (an agent with no grant, a pod app, an intent action, an automation) is filed as a messaging.external.send PROPOSAL on that channel: it shows as a proposed message there, and the person approves it; it is never sent before. Approved, it is sent once. LinkedIn sends only to a 1st-degree connection: a message to someone not connected yet is still filed, HELD (`held` on the result and on the proposal, the next step named), never sent and never lost; an approval while they are still not connected keeps it pending and held, and it becomes sendable once they connect and lands in the channel as an outbound message. An owner's own send goes direct. Only the person whose conversation it is can send in it. `subject` is shown to the person and kept on the message; tools that take a subject do not receive it yet. Never file a message as an outreach touch or a note. Returns { success, channelId, messageId?, externalMessageId?, proposed?, proposalId?, held?, error?, errorClass? } (proposed=true when routed to review; held = filed but not sendable yet). Read the conversation first with channel.history.",
      parameters: {
        type: "object",
        required: [],
        properties: {
          to: {
            type: "string",
            format: "uuid",
            description:
              "The person or company (entity id) to write to. Their channel on the tool is used, or opened.",
          },
          channelId: {
            type: "string",
            format: "uuid",
            description:
              "An existing EXTERNAL channel (a conversation) to send on.",
          },
          provider: {
            type: "string",
            description:
              "With `to`: the tool (linkedin, email…) when the person can be reached on several.",
          },
          accountId: {
            type: "string",
            description:
              "The connected account to send from (messaging.accounts `externalId`). Defaults to the channel's account, else your only account on the tool.",
          },
          content: { type: "string", description: "The message text." },
          text: {
            type: "string",
            description: "Same as content (the send_message intent's word).",
          },
          subject: {
            type: "string",
            description:
              "Optional subject (email). Shown to the person with the proposed message and kept on the sent message; the connector derives its own reply envelope, so the tool does not receive it yet.",
          },
          inReplyTo: {
            type: "string",
            description:
              "Optional parent Message-Id for threading. Advisory: derived by the connector; not threaded into the send today.",
          },
        },
      },
      // A pod app asks the intent with ONE input ({ to, text, subject? }) and
      // picks one of the person's accounts (listed by messaging.accounts).
      inputMap: {
        params: {
          to: "$.to",
          content: "$.text",
          subject: "$.subject",
          accountId: "$account.id",
          provider: "$account.provider",
        },
        accounts: {
          verb: "messaging.accounts",
          id: "externalId",
          label: "displayName",
          provider: "provider",
        },
      },
    },
    {
      name: "messaging.accounts",
      kind: "builtin",
      scope: "pod",
      metadata: { readOnly: true },
      description:
        "List the person's connected messaging accounts (LinkedIn, email, WhatsApp…): the accounts messaging.send can send from. READ, auto-runs. Returns { accounts: [{ externalId, displayName, provider, status }] }; pass an externalId to messaging.send as accountId.",
      parameters: {
        type: "object",
        properties: {
          provider: {
            type: "string",
            description: "Only the accounts on this tool (linkedin, email…).",
          },
        },
      },
    },
    {
      name: "channel.history",
      kind: "builtin",
      scope: "pod",
      metadata: { readOnly: true },
      description:
        "Read the conversation with a person: each of their channels (one per tool and account) with its latest messages, newest first — direction inbound/outbound and delivery status — and the proposed messages waiting for approval. By person (entityId) or one channel (channelId), exactly one. The channel is the conversation: use this to check whether a message was sent or answered, never an outreach touch. READ, auto-runs. Returns { channels: [{ channelId, provider, chatId, messages: [{ id, content, at, direction, deliveryStatus, authorType }], proposed: [{ proposalId, text, createdAt, draftedBy, reviewUrl }] }] }.",
      parameters: {
        type: "object",
        properties: {
          entityId: { type: "string", format: "uuid" },
          channelId: { type: "string", format: "uuid" },
          limit: {
            type: "integer",
            minimum: 1,
            maximum: 50,
            description: "Messages per channel (default 20, max 50).",
          },
        },
      },
    },
    {
      name: "snippet.render",
      kind: "builtin",
      scope: "pod",
      metadata: { readOnly: true },
      description:
        'Render a stored snippet (a text with variables, kind `snippet`) once and return the text: { text, misses }. `values` fills its variables by name; a variable declared `from: "subject.<field>"` fills from `subjectEntityId` (title, preview or a property) when you give no value, read only if the person may read that entity. A required variable with no value (and no default) refuses the render and names it. An optional one with none renders empty and is listed in `misses`, as is any unknown {name} left as written. Built-ins {today}, {now}, {me}, {clipboard}, {selection} are filled when not declared. A retired snippet is refused. A value containing braces is kept literally. READ, auto-runs, writes nothing: to send the text use messaging.send.',
      parameters: {
        type: "object",
        properties: {
          snippetId: { type: "string", format: "uuid" },
          values: {
            type: "object",
            description: "Variable values by name.",
            additionalProperties: true,
          },
          subjectEntityId: {
            type: "string",
            format: "uuid",
            description:
              "The entity that `from: subject.<field>` variables read from.",
          },
          workspaceId: { type: "string", format: "uuid" },
        },
        required: ["snippetId"],
      },
    },
    {
      name: "document.generate",
      kind: "builtin",
      scope: "pod",
      description:
        "Generate a record's document from the template it pins: the record holds the template's id in one of its properties; the template is a record whose body is the Markdown template and whose `template-config` property is the schema plus `bindings`, one per declared field: { from: 'title' } (the record's title), { from: 'property', property } (one of its properties) or { from: 'reference', property, kind? } (the title of the record that property names, of that kind when given). The result replaces the record's body. Only while the record's status is in the open lifecycle category: any other status is refused, as are no template or several, an unreadable template or reference, a reference of another kind, an empty template, a broken config, a body-less record, and a bound `currency` the template is not written for. When the template refuses the data, nothing is written and you get { status: 'not_rendered', missing, invalid, problems }. Otherwise { status: 'rendered', documentId, misses, write }: the body is replaced through the document patch door, so an agent's write is a proposal (write.status 'proposed' is success).",
      parameters: {
        type: "object",
        properties: {
          entityId: {
            type: "string",
            format: "uuid",
            description: "The record whose body is generated.",
          },
        },
        required: ["entityId"],
      },
    },
    {
      name: "governance.recommend_tighten",
      kind: "builtin",
      scope: "pod",
      description:
        "Governance calibration: scan recent REJECTED agent proposals, cluster them by shape, and file a pending governance.tighten_lane proposal for any shape the humans reject consistently (conservative floor). The mirror of the trusted-lane widen scanner — approving a tighten proposal pins that agent write-motif to review (a governance_rules row, verdict:'propose'). Takes NO params (scans pod-wide agent behaviour). Read-only w.r.t. graph data (files review items only): auto-runs inside the daily calibration cron. Returns { proposalsFiled, proposalIds }.",
      parameters: {
        type: "object",
        properties: {},
      },
    },
    {
      name: "governance.recommend_raise_ceiling",
      kind: "builtin",
      scope: "pod",
      description:
        "Governance calibration: scan each agent's daily auto-write volume on the events spine and file a pending governance.raise_ceiling proposal for any agent that keeps hitting its per-UTC-day write ceiling. The numeric-limit twin of governance.recommend_tighten — approving a raise proposal inserts a higher governance_ceilings row (and supersedes the prior one). Takes NO params (scans pod-wide agent behaviour). Read-only w.r.t. graph data (files review items only): auto-runs inside the daily calibration cron. Returns { proposalsFiled, proposalIds }.",
      parameters: {
        type: "object",
        properties: {},
      },
    },
    {
      name: "governance.recommend_raise_proposal_cap",
      kind: "builtin",
      scope: "pod",
      description:
        "Governance calibration: scan each agent's CURRENT pending-proposal count against its resolved pending_proposal_cap and file a pending settings.update cap-raise proposal for any agent that is BLOCKED (at/over its cap). The pending_proposal_cap twin of governance.recommend_raise_ceiling — approving it inserts a higher governance_ceilings row (axis pending_proposal_cap) via the unified settings door. Takes NO params (scans pod-wide agent behaviour). Read-only w.r.t. graph data (files review items only): auto-runs inside the daily calibration cron. Returns { proposalsFiled, proposalIds }.",
      parameters: {
        type: "object",
        properties: {},
      },
    },
    {
      name: "automation.recommend_health",
      kind: "builtin",
      scope: "pod",
      description:
        "Automation health warden: scan every ENABLED, producer-backed automation (trigger event/cron/webhook) older than the grace period and file ONE grouped automation.health_advisory proposal per owning human listing the automations that have NEVER produced a run row. EFFECT-BASED — the evidence is the ABSENCE of rows in the automation_runs ledger, never a run's reported status, so a status field that lies cannot make it certify a dead automation healthy. Catches the 'built with zero producers' class: a trigger the authoring grammar advertises that nothing downstream ever emits. Approval is acknowledgement-only — it pauses and archives NOTHING. Takes NO params (scans pod-wide). Read-only w.r.t. graph data (files review items only): auto-runs inside the daily calibration cron. Returns { proposalsFiled, proposalIds, findings }.",
      parameters: {
        type: "object",
        properties: {},
      },
    },
    {
      name: "pod_health.read_section",
      kind: "builtin",
      scope: "pod",
      // No intent fits a pod-internal health read: reached by name, from a
      // playbook stage's tools (INTENTIONALLY_UNROUTABLE in the
      // intent-reachability tripwire). A limited key names it at
      // /capabilities/execute, gated on `health.read`
      // (FENCED_RAW_VERB_PERMISSIONS, access/grant-door-fence.ts).
      description:
        "Read one pod health section exactly as synap_diagnose type:<section> reads it: its mark, each metric's newest reading (KPI) and its 14-day trend. section: 'work' (sessions, goals, playbooks, what is owed to the person) or 'reactions' (automations and rules). Only the pod owner or an admin, or an agent or the pod's AI acting for one. A key whose access is limited reads it once it holds the permission 'health.read'; without it, it gets { status: 'withheld', section, reason, allowed, permission: 'health.read', request } (request = the access request already filed: give the person its url, one approval, then go on), never an empty answer; a plain member is refused. Answer: { status: 'ok', section, report: { mode: 'class', type, summary, detail } }. Read-only.",
      parameters: {
        type: "object",
        required: ["section"],
        properties: {
          section: {
            type: "string",
            enum: ["work", "reactions"],
            description: "The health section to read.",
          },
        },
      },
    },
    {
      name: "perf.report",
      kind: "builtin",
      scope: "pod",
      // No intent fits a pod-internal load read: reached by name, from a
      // playbook stage's tools, an automation or synap_run_capability
      // (INTENTIONALLY_UNROUTABLE in the intent-reachability tripwire). A
      // limited key names it at /capabilities/execute, gated on `perf.read`
      // (FENCED_RAW_VERB_PERMISSIONS, access/grant-door-fence.ts).
      description:
        "Read what the pod measured of its own load over a window (default: the last hour): Postgres statement time of the pod's database from pg_stat_statements, snapshotted every 10 minutes (execution and planning time and calls over every statement, and the top statements with calls, time, mean, share of the total and, for a plain query, its normalized SQL text; a utility statement's text is never shown), whether an interval swallowed a stopped job (covered.longIntervals), and MCP tool timings (calls, failures, total, mean and max ms per tool), each with the same-length window just before for deltas. Use when: the pod is slow or its database is busy and you need which statements or tools cost. statements.status is 'measured', 'unavailable' (pg_stat_statements could not be read: reason says why; totals are null, never zero) or 'not_measured_yet'. Only the pod owner or an admin, or an agent or the pod's AI acting for one, whose key holds the permission 'perf.read' and is not limited to some spaces, projects or objects; without it the refusal names the permission and the access request already filed (give the person its url); anyone else is refused. Args: since, until (ISO times). Read-only.",
      parameters: {
        type: "object",
        properties: {
          since: {
            type: "string",
            description:
              "Window start, ISO time (default: one hour before until).",
          },
          until: {
            type: "string",
            description: "Window end, ISO time (default: now).",
          },
        },
      },
    },
    {
      name: "governance.recommend_tighten_posture",
      kind: "builtin",
      scope: "pod",
      description:
        "Governance calibration: scan recent REJECTED agent proposals GROUPED BY CHANNEL (across all agents) and file a pending governance.tighten_posture proposal for any channel the humans reject consistently (conservative floor). The channel-scoped twin of governance.recommend_tighten — approving a posture proposal creates a config_settings guideline (posture:'propose', scope:'channel') routing that channel's writes to review. Takes NO params (scans pod-wide channel behaviour). Read-only w.r.t. graph data (files review items only): auto-runs inside the daily calibration cron. Returns { proposalsFiled, proposalIds }.",
      parameters: {
        type: "object",
        properties: {},
      },
    },
    // ── PDF tools (W1) — the pod's internal PDF engine (Stirling PDF) ───────
    // Handlers: builtin-verbs.ts → services/pdf/run-pdf-verb.ts. Every verb but
    // pdf.info makes a NEW governed file linked `derived_from` its source(s).
    {
      name: "pdf.ocr",
      kind: "builtin",
      scope: "pod",
      // No intent fits a pod-internal file transform: reached by name
      // (INTENTIONALLY_UNROUTABLE in the intent-reachability tripwire).
      description:
        'Make a scanned PDF searchable: OCR adds an invisible text layer over each page image. Use when: a PDF\'s text cannot be selected or searched. Don\'t use when: the PDF already has text and you want its words (pdf.to_markdown). Runs on the pod\'s own PDF engine; the file never leaves the pod. The source is never changed: the result is a NEW file, linked to its source by a derived_from relation. If the engine is off on this pod or not answering, nothing runs and the error says so (reasonCode PDF_ENGINE_OFF / PDF_ENGINE_DOWN): tell the user, never retry blindly. Returns { status: created|proposed, fileEntityId?, proposalId?, reviewUrl?, documentId, title, mimeType, size, sourceFileIds, link: linked|proposed|failed|pending, links[], note? }; link is pending while the new file itself awaits review. Args: fileId (a pod PDF file); languages (Tesseract codes, default ["eng"], e.g. ["eng","fra"]); mode (skip-text: only pages with no text, the default; force-ocr: every page). Can take minutes.',
      parameters: {
        type: "object",
        required: ["fileId"],
        properties: {
          fileId: { type: "string", format: "uuid" },
          languages: {
            type: "array",
            items: { type: "string", pattern: "^[a-z]{3}(?:_[a-z]{3,4})?$" },
            minItems: 1,
            maxItems: 10,
          },
          mode: { type: "string", enum: ["skip-text", "force-ocr"] },
        },
      },
    },
    {
      name: "pdf.compress",
      kind: "builtin",
      scope: "pod",
      // No intent fits a pod-internal file transform: reached by name
      // (INTENTIONALLY_UNROUTABLE in the intent-reachability tripwire).
      description:
        "Make a PDF smaller. Use when: a PDF is too heavy to send or store. Runs on the pod's own PDF engine; the file never leaves the pod. The source is never changed: the result is a NEW file, linked to its source by a derived_from relation. If the engine is off on this pod or not answering, nothing runs and the error says so (reasonCode PDF_ENGINE_OFF / PDF_ENGINE_DOWN): tell the user, never retry blindly. Returns { status: created|proposed, fileEntityId?, proposalId?, reviewUrl?, documentId, title, mimeType, size, sourceFileIds, link: linked|proposed|failed|pending, links[], note? }; link is pending while the new file itself awaits review. Args: fileId (a pod PDF file); level (1 lightest \u2026 9 strongest, default 5).",
      parameters: {
        type: "object",
        required: ["fileId"],
        properties: {
          fileId: { type: "string", format: "uuid" },
          level: { type: "integer", minimum: 1, maximum: 9 },
        },
      },
    },
    {
      name: "pdf.merge",
      kind: "builtin",
      scope: "pod",
      // No intent fits a pod-internal file transform: reached by name
      // (INTENTIONALLY_UNROUTABLE in the intent-reachability tripwire).
      description:
        "Join 2 to 20 PDFs into one, in the order given. The sources are kept as they are. Runs on the pod's own PDF engine; the file never leaves the pod. The source is never changed: the result is a NEW file, linked to its source by a derived_from relation. If the engine is off on this pod or not answering, nothing runs and the error says so (reasonCode PDF_ENGINE_OFF / PDF_ENGINE_DOWN): tell the user, never retry blindly. Returns { status: created|proposed, fileEntityId?, proposalId?, reviewUrl?, documentId, title, mimeType, size, sourceFileIds, link: linked|proposed|failed|pending, links[], note? }; link is pending while the new file itself awaits review. Args: fileIds (2-20 pod PDF files, in order).",
      parameters: {
        type: "object",
        required: ["fileIds"],
        properties: {
          fileIds: {
            type: "array",
            items: { type: "string", format: "uuid" },
            minItems: 2,
            maxItems: 20,
          },
        },
      },
    },
    {
      name: "pdf.split",
      kind: "builtin",
      scope: "pod",
      // No intent fits a pod-internal file transform: reached by name
      // (INTENTIONALLY_UNROUTABLE in the intent-reachability tripwire).
      description:
        'Cut a PDF into parts at the pages given: each listed page ends a part ("1-3,5", "all" for one file per page, or "2n"). The parts come back as ONE ZIP of PDF files, stored as one file (mimeType application/zip). Runs on the pod\'s own PDF engine; the file never leaves the pod. The source is never changed: the result is a NEW file, linked to its source by a derived_from relation. If the engine is off on this pod or not answering, nothing runs and the error says so (reasonCode PDF_ENGINE_OFF / PDF_ENGINE_DOWN): tell the user, never retry blindly. Returns { status: created|proposed, fileEntityId?, proposalId?, reviewUrl?, documentId, title, mimeType, size, sourceFileIds, link: linked|proposed|failed|pending, links[], note? }; link is pending while the new file itself awaits review. Args: fileId (a pod PDF file); pages (required).',
      parameters: {
        type: "object",
        required: ["fileId", "pages"],
        properties: {
          fileId: { type: "string", format: "uuid" },
          pages: { type: "string", minLength: 1, maxLength: 200 },
        },
      },
    },
    {
      name: "pdf.redact",
      kind: "builtin",
      scope: "pod",
      // No intent fits a pod-internal file transform: reached by name
      // (INTENTIONALLY_UNROUTABLE in the intent-reachability tripwire).
      description:
        "Black out words in a PDF for good: the pages are turned into images after redaction, so the hidden text cannot be recovered (and the result's text is no longer selectable). Use when: a PDF must be shared without names, numbers or other terms. Runs on the pod's own PDF engine; the file never leaves the pod. The source is never changed: the result is a NEW file, linked to its source by a derived_from relation. If the engine is off on this pod or not answering, nothing runs and the error says so (reasonCode PDF_ENGINE_OFF / PDF_ENGINE_DOWN): tell the user, never retry blindly. Returns { status: created|proposed, fileEntityId?, proposalId?, reviewUrl?, documentId, title, mimeType, size, sourceFileIds, link: linked|proposed|failed|pending, links[], note? }; link is pending while the new file itself awaits review. Args: fileId (a pod PDF file); terms (1-50 words or phrases, one per entry, no newlines); useRegex (terms are regular expressions); wholeWord (match whole words only).",
      parameters: {
        type: "object",
        required: ["fileId", "terms"],
        properties: {
          fileId: { type: "string", format: "uuid" },
          terms: {
            type: "array",
            items: { type: "string", minLength: 1, maxLength: 500 },
            minItems: 1,
            maxItems: 50,
          },
          useRegex: { type: "boolean" },
          wholeWord: { type: "boolean" },
        },
      },
    },
    {
      name: "pdf.to_pdf",
      kind: "builtin",
      scope: "pod",
      // No intent fits a pod-internal file transform: reached by name
      // (INTENTIONALLY_UNROUTABLE in the intent-reachability tripwire).
      description:
        "Turn a pod file into a PDF: an Office document (Word, Excel, PowerPoint, OpenDocument, RTF, CSV, text), an image (PNG, JPEG, GIF, WebP, BMP, TIFF), an HTML page or a Markdown file. Any other type is refused (reasonCode UNSUPPORTED_TYPE). Runs on the pod's own PDF engine; the file never leaves the pod. The source is never changed: the result is a NEW file, linked to its source by a derived_from relation. If the engine is off on this pod or not answering, nothing runs and the error says so (reasonCode PDF_ENGINE_OFF / PDF_ENGINE_DOWN): tell the user, never retry blindly. Returns { status: created|proposed, fileEntityId?, proposalId?, reviewUrl?, documentId, title, mimeType, size, sourceFileIds, link: linked|proposed|failed|pending, links[], note? }; link is pending while the new file itself awaits review. Args: fileId (the pod file).",
      parameters: {
        type: "object",
        required: ["fileId"],
        properties: {
          fileId: { type: "string", format: "uuid" },
        },
      },
    },
    {
      name: "pdf.to_markdown",
      kind: "builtin",
      scope: "pod",
      // No intent fits a pod-internal file transform: reached by name
      // (INTENTIONALLY_UNROUTABLE in the intent-reachability tripwire).
      description:
        "Turn a PDF's text into a new Markdown file (headings, lists and tables kept where the engine finds them). Use when: you need a PDF's words to read, quote or edit. Runs on the pod's own PDF engine; the file never leaves the pod. The source is never changed: the result is a NEW file, linked to its source by a derived_from relation. If the engine is off on this pod or not answering, nothing runs and the error says so (reasonCode PDF_ENGINE_OFF / PDF_ENGINE_DOWN): tell the user, never retry blindly. Returns { status: created|proposed, fileEntityId?, proposalId?, reviewUrl?, documentId, title, mimeType, size, sourceFileIds, link: linked|proposed|failed|pending, links[], note? }; link is pending while the new file itself awaits review. Args: fileId (a pod PDF file).",
      parameters: {
        type: "object",
        required: ["fileId"],
        properties: {
          fileId: { type: "string", format: "uuid" },
        },
      },
    },
    {
      name: "pdf.from_document",
      kind: "builtin",
      scope: "pod",
      // No intent fits a pod-internal file transform: reached by name
      // (INTENTIONALLY_UNROUTABLE in the intent-reachability tripwire).
      description:
        "Print a pod document (Markdown, plain text or an HTML page) as a NEW PDF file. Use when: a document must be sent, attached or archived as a PDF. Don't use when: the source is a stored file (Word, image, HTML file): use pdf.to_pdf with its file id. Every embed is written as its readable text, never as a directive. An HTML page is printed with its own design, in light colours on white paper, by the pod's own browser: its scripts are off, so what it draws with scripts or live reads is missing from the PDF. Runs on the pod; the text never leaves it. A document that has a release prints that RELEASE, not a newer draft (one never released prints its live text). The document is never changed: the result is a NEW file, linked to the document's entity by a derived_from relation, and readable by exactly the document's readers (a private document gives a private PDF). If the engine is off on this pod or not answering, nothing runs and the error says so (reasonCode PDF_ENGINE_OFF / PDF_ENGINE_DOWN): tell the user, never retry blindly; a person can still print the document from its page. A document you cannot read is refused before anything is sent (reasonCode DOCUMENT_NOT_READABLE); one that is neither text nor an HTML page is refused (reasonCode NOT_A_TEXT_DOCUMENT); one whose space you read but cannot add to is refused before anything is sent (reasonCode PDF_RESULT_NOT_KEPT). Returns { status: created|proposed, fileEntityId?, proposalId?, reviewUrl?, documentId, title, mimeType, size, sourceFileIds, sourceDocumentId, sourceVersionId?, releaseNumber? (set only when a release was printed), link: linked|proposed|failed|pending|none, links[] }; link is none when the document has no entity to link to. Args: documentId (a pod document); paper? (an HTML page only: { paper: a4|a4-landscape|letter|letter-landscape, margins: narrow|normal|wide, header: none|title|numbers|both }; left out, A4).",
      parameters: {
        type: "object",
        required: ["documentId"],
        properties: {
          documentId: { type: "string", format: "uuid" },
          paper: {
            type: "object",
            properties: Object.fromEntries(
              PAGE_PAPER.map((f) => [
                f.key,
                { type: "string", enum: [...f.options] },
              ])
            ),
          },
        },
      },
    },
    {
      name: "pdf.info",
      kind: "builtin",
      scope: "pod",
      // No intent fits a pod-internal file transform: reached by name
      // (INTENTIONALLY_UNROUTABLE in the intent-reachability tripwire).
      description:
        "Read a PDF's facts: pages, metadata, encryption and permissions, fonts, images, forms, compliance (PDF/A). READ-ONLY: creates nothing; runs on the pod's own PDF engine and the file never leaves the pod. If the engine is off or not answering, nothing runs and the error says so (reasonCode PDF_ENGINE_OFF / PDF_ENGINE_DOWN). Returns { fileId, info } (the engine's JSON report). Args: fileId (a pod PDF file).",
      parameters: {
        type: "object",
        required: ["fileId"],
        properties: {
          fileId: { type: "string", format: "uuid" },
        },
      },
    },
  ],
};

/** The builtin verb NAMES this seeder registers — used by the convergence guard. */
const SYNAP_CORE_SKILL_NAMES = SYNAP_CORE_DEFINITION.skills.map((s) => s.name);

/** A row last written this soon after it was made was only ever seeded. */
const MADE_WITHIN_MS = 60_000;

/** Which of `names` are built-in verbs that are not on this pod (yet). */
async function absentBuiltInVerbs(names: string[]): Promise<string[]> {
  const builtIn = SYNAP_CORE_SKILL_NAMES.filter((n) => names.includes(n));
  if (builtIn.length === 0) return [];
  const rows = await db
    .select({ name: skills.name })
    .from(skills)
    .where(and(isNull(skills.workspaceId), inArray(skills.name, builtIn)));
  const here = new Set(rows.map((r) => r.name));
  return builtIn.filter((n) => !here.has(n));
}

/** Was this pod ever seeded: has it a built-in verb, or had it one? */
export async function anyBuiltInVerb(): Promise<boolean> {
  return (
    !!(await readSeededTools()) ||
    (await absentBuiltInVerbs(SYNAP_CORE_SKILL_NAMES)).length <
      SYNAP_CORE_SKILL_NAMES.length
  );
}

/**
 * The built-in verbs among `names` this pod does not have. A pod that never
 * was seeded is, first; on any other a missing one stays missing (it may have
 * been removed). Empty at once on a pod that has them.
 */
export async function missingBuiltInVerbs(names: string[]): Promise<string[]> {
  if ((await absentBuiltInVerbs(names)).length === 0) return [];
  // The pod's own act, whoever installs: not under the caller's key or agent.
  await runOutsideRequestContext(runOwnerSeed);
  return absentBuiltInVerbs(names);
}

/** Is every built-in verb on this pod, but for those somebody removed? */
export async function builtInVerbsReady(): Promise<boolean> {
  const [absent, kept] = await Promise.all([
    absentBuiltInVerbs(SYNAP_CORE_SKILL_NAMES),
    readSeededTools(),
  ]);
  return absent.every((n) => kept?.removed.includes(n));
}

/** The built-in tools somebody removed here that this version still brings. */
export async function removedBuiltInTools(): Promise<string[]> {
  const removed = (await readSeededTools())?.removed ?? [];
  return removed.filter((n) => SYNAP_CORE_SKILL_NAMES.includes(n));
}

/**
 * Put ONE removed built-in tool back, switched on. `false` = it was not
 * removed. Under the seed's lock (`seed-for-owner.ts`), so no start runs
 * beside it. A seed that fails leaves the tool removed, and throws; one that
 * is back but could not be switched on throws too, and says that.
 */
export async function putBackBuiltInTool(name: string): Promise<boolean> {
  return withAdvisoryLock("synap:seed", "for-owner", async () => {
    if (!(await removedBuiltInTools()).includes(name)) return false;
    const drop = (list: string[] = []) => list.filter((n) => n !== name);
    await db.transaction((tx) =>
      changeSeededTools(tx, (kept) => ({
        ever: drop(kept?.ever),
        removed: drop(kept?.removed),
        own: drop(kept?.own),
      }))
    );
    await ensureSynapCoreCapability();
    if ((await absentBuiltInVerbs([name])).length === 0) {
      // The seed reports nothing: it may have stopped before it switched it on.
      await db
        .update(skills)
        .set({ approved: true })
        .where(
          and(
            isNull(skills.workspaceId),
            eq(skills.name, name),
            eq(skills.approved, false)
          )
        )
        .catch((err: unknown) => {
          throw new TRPCError({
            code: "CONFLICT",
            message: `The built-in tool "${name}" is back, but not switched on. Switch it on from its page.`,
            cause: err,
          });
        });
      return true;
    }
    await db.transaction((tx) => noteBuiltInRemoved(tx, name));
    // Not a server fault's code: a person would read a masked sentence.
    throw new TRPCError({
      code: "CONFLICT",
      message: `The built-in tool "${name}" could not be put back. It is still removed.`,
    });
  });
}

/**
 * Ensure the `synap-core` built-in capability exists. Safe to call on every boot.
 * Non-fatal: any failure (or a pre-bootstrap pod) is logged and swallowed.
 */
export async function ensureSynapCoreCapability(): Promise<void> {
  try {
    // Convergence guard: skip ONLY when the pod-wide "Synap Core" capability
    // exists AND every builtin verb the current definition declares is already
    // seeded as a pod-wide skill. A pod that predates a newly-added verb (e.g.
    // `output.generate`) is MISSING a skill → fall through and re-run the
    // idempotent applier, which adds only the absent skills (existing ones are a
    // no-op reuse). This lets the seeder converge existing pods, not just fresh ones.
    const [existing] = await db
      .select({ id: capabilities.id })
      .from(capabilities)
      .where(
        and(
          eq(capabilities.name, SYNAP_CORE_DEFINITION.name),
          isNull(capabilities.workspaceId)
        )
      )
      .limit(1);
    // What the pod has of them now: what the drift is read on, whose switch is
    // left as it is, and which are gone.
    const seededSkills = existing
      ? await db
          // Every column `PROJECTED_SKILL_FIELDS` compares — an omitted column
          // reads `undefined` on every row, which is drift the comparator would
          // report on every boot (or, the other way round, a diff that can never
          // fire). Kept in lock-step with the same select in the general
          // capability reconcile.
          .select({
            id: skills.id,
            approved: skills.approved,
            createdAt: skills.createdAt,
            updatedAt: skills.updatedAt,
            name: skills.name,
            parameters: skills.parameters,
            providerSpec: skills.providerSpec,
            code: skills.code,
            description: skills.description,
            kind: skills.kind,
            scope: skills.scope,
            category: skills.category,
            agentTypes: skills.agentTypes,
            executionMode: skills.executionMode,
            timeoutSeconds: skills.timeoutSeconds,
            // PROJECTED_SKILL_FIELDS.intent reads the ROUTING INTENT off the
            // column (migration 0292). Kept in lock-step with the same select in
            // reconcile-capabilities-to-templates.ts — this file converges Synap
            // Core's own 47 builtins, which are exactly the ones a `tools: []`
            // definition left unroutable by intent.
            intent: skills.intent,
            // PROJECTED_SKILL_FIELDS.urlPatterns (0330). Lock-step with the
            // general reconcile's select; omitted, it reads `undefined` and a
            // builtin reader's declared URLs would drift every boot.
            urlPatterns: skills.urlPatterns,
            urlPatternsSource: skills.urlPatternsSource,
            // PROJECTED_SKILL_FIELDS.inputMap (0368) — omitted, a template's
            // new intent input map would diff clean and never land.
            inputMap: skills.inputMap,
            // PROJECTED_SKILL_FIELDS.offer (0610).
            offer: skills.offer,
            // PROJECTED_SKILL_FIELDS.metadata reads `allowedHosts` out of this
            // bag. Omit the column and it is `undefined` on every row — a
            // declared egress allowlist would then never be seen as drift.
            metadata: skills.metadata,
          })
          .from(skills)
          .where(
            and(
              isNull(skills.workspaceId),
              inArray(skills.name, SYNAP_CORE_SKILL_NAMES)
            )
          )
      : [];
    const had = new Map(seededSkills.map((s) => [s.name, s]));
    const kept = existing ? await readSeededTools() : null;
    // A removed name that has a row: an older version of the software made it
    // again (a rollback). Never deleted: somebody may want it by now.
    const returned = seededSkills.filter((s) => kept?.removed.includes(s.name));
    const isUntouched = (s: (typeof returned)[number]) =>
      s.updatedAt.getTime() - s.createdAt.getTime() < MADE_WITHIN_MS;
    const switchedOff = returned.filter((s) => s.approved && isUntouched(s));
    if (switchedOff.length > 0)
      await db
        .update(skills)
        .set({ approved: false, updatedAt: new Date() })
        .where(
          inArray(
            skills.id,
            switchedOff.map((s) => s.id)
          )
        );
    for (const s of switchedOff) had.set(s.name, { ...s, approved: false });
    const leftAsIs = returned.filter((s) => !isUntouched(s)).map((s) => s.name);
    const own = new Set(
      [...(kept?.own ?? []), ...leftAsIs].filter((n) => had.has(n))
    );
    const removed = new Set(
      [...(kept?.removed ?? []), ...(kept?.ever ?? [])].filter(
        (n) => !had.has(n)
      )
    );
    const definition: CapabilityDefinition = {
      ...SYNAP_CORE_DEFINITION,
      skills: SYNAP_CORE_DEFINITION.skills.filter(
        (s) => !removed.has(s.name) && !own.has(s.name)
      ),
    };
    const keepList = async () => {
      const present = await db
        .select({ name: skills.name })
        .from(skills)
        .where(
          and(
            isNull(skills.workspaceId),
            inArray(skills.name, SYNAP_CORE_SKILL_NAMES)
          )
        );
      await db.transaction((tx) =>
        changeSeededTools(tx, (now) => ({
          ever: [
            ...(now?.ever ?? []),
            ...removed,
            ...present.map((s) => s.name),
          ],
          // What was removed while this ran is kept; what is here is not removed.
          removed: [...(now?.removed ?? []), ...removed].filter(
            (n) => !present.some((s) => s.name === n)
          ),
          own: [...own],
        }))
      );
      if (switchedOff.length > 0 || leftAsIs.length > 0)
        await tellBuiltInTools({
          switchedOff: switchedOff.map((s) => s.name),
          leftAsIs,
        });
    };
    if (existing) {
      // Definition-drift detection: a seeded verb whose stored projection (the
      // `PROJECTED_SKILL_FIELDS` set) differs from the code definition
      // (the catalog "lying" — e.g. a param was added in code but the name-only
      // guard never re-projected it). Falling through re-runs the (now
      // field-refreshing) applier, which self-heals the catalog — no manual
      // backfill migration needed. Shared with the general capability reconcile
      // (`capability-drift.ts`) so both guards stay in lock-step.
      const { missing, drifted } = capabilityDefinitionDrift(
        seededSkills.filter((s) => !own.has(s.name)),
        definition
      );
      if (missing.length === 0 && drifted.length === 0) {
        logger.debug(
          "synap-core capability + all builtin verbs present and in sync — skipping seed"
        );
        if (
          !kept ||
          returned.length > 0 ||
          [...removed].some((n) => !kept.removed.includes(n))
        )
          await keepList();
        return;
      }
      logger.info(
        { missing, drifted },
        "synap-core needs convergence (missing verb(s) and/or definition drift) — re-projecting"
      );
    }

    const ownerUserId = await resolvePodOwnerUserId();
    if (!ownerUserId) {
      logger.info(
        "No pod owner yet (pre-bootstrap) — deferring synap-core seed to a later boot"
      );
      return;
    }

    // Pod-scoped capability (all skills scope=pod) → the applier creates skills +
    // container pod-wide (workspace_id NULL); pass a null-workspace operator ctx.
    const ctx = {
      db,
      authenticated: true as const,
      userId: ownerUserId,
      workspaceId: null,
      workspaceRole: "owner",
    } as unknown as Context;

    const result = await createCapabilityFromDefinition(definition, {}, ctx, {
      officialSource: true,
    });

    // First-party system verbs are trusted by construction (pod-owner seeded) —
    // born approved so the built-in capability is usable without a manual approve
    // step. (Non-instruction skills otherwise default to approved=false.) One
    // that was here keeps its switch: a person's "off" stays off, and one that
    // was on is not turned off by its own new version.
    const onIds = result.created.skills
      .filter((s) => had.get(s.name)?.approved ?? true)
      .map((s) => s.skillId)
      .filter((id): id is string => Boolean(id));
    if (onIds.length > 0) {
      await db
        .update(skills)
        .set({ approved: true })
        .where(inArray(skills.id, onIds));
    }
    await keepList();
    // A pod from before the list: what was missing came back, and nothing says
    // whether somebody had removed it. Its admins are told, once.
    const added = definition.skills
      .map((s) => s.name)
      .filter((n) => !had.has(n));
    if (!kept && had.size > 0 && added.length > 0)
      await tellBuiltInTools({ added });

    logger.info(
      {
        container: result.created.container?.id,
        skills: result.created.skills.map((s) => s.name),
      },
      "Seeded synap-core built-in capability"
    );
  } catch (err) {
    logger.warn(
      { err },
      "Failed to seed synap-core capability on startup (non-fatal)"
    );
  }
}
