/**
 * `buildProposalChanges` — flatten a proposal's request payload into the
 * before/after `ProposalReviewChange[]` diff the review card renders.
 * Extracted verbatim from proposals.ts (Wave 5 router-decomposition).
 */

import { parseBoxDeclaration } from "../../services/box-runs/box-spec.js";
import { declaredReadOnly } from "../../services/capabilities/capability-drift.js";
import type {
  ProposalFieldDrift,
  ProposalReviewChange,
} from "@synap-core/types";
import {
  humanizeToken,
  resolveSpaceBriefFieldLabel,
} from "@synap-core/types/vocabulary";
import { stableStringify } from "../../utils/stable-stringify.js";
import { keptPreview } from "../../services/template-apply/other-space-words.js";
import { spaceUpdatePreviewRows } from "../../services/package-updates/space-update-preview-rows.js";
import {
  describeDeclaredRead,
  parseDeclaredReads,
} from "@synap-core/types/cell-bridge";
import {
  labelFromPath,
  valueTypeOf,
  type ProposalPreviousData,
} from "./display.js";

/**
 * Envelope/infra keys that must never surface as a user-facing change row in the
 * generic (non-entity) fallback in `buildProposalChanges`. Mirrors the frontend
 * INFRA_KEYS set (useProposalPresentation.ts) so the two derivations agree. The
 * entity path never consults this — it only walks the explicit
 * title/description/profileSlug/documentId + `properties.*` keys.
 */
// Cross-repo duplicate: intentionally kept in sync with `INFRA_KEYS` in
// synap-app/packages/hooks/src/proposal-types/useProposalPresentation.ts. No
// shared package exists across the backend/frontend repo boundary for this
// constant — MUST stay byte-identical when either side changes.
const NON_ENTITY_INFRA_KEYS = new Set([
  "source",
  "sourceId",
  "_summary",
  "summary",
  "changeType",
  "operations",
  "correlationId",
  "requestId",
  "requestedEventId",
  "validatedEventId",
  "completedEventId",
  "workspaceId",
  "targetType",
  "targetId",
  "data",
  "global",
  "reasoning",
  "id",
  "documentId",
  "content",
  "title",
  "description",
  "profileSlug",
]);

/**
 * Pod PLUMBING the producers stamp on a payload — governance bookkeeping, slot
 * claims, provenance flags. Never a change a reviewer approves, so never a row.
 * Backend-only on purpose: `NON_ENTITY_INFRA_KEYS` above is a byte-identical
 * cross-repo twin and must not drift, so the keys the generic fallback newly
 * meets (it now runs on EVERY payload, not only an otherwise-empty one) are
 * stripped here. Any `_`-prefixed key (`_autoApprove`, `_meta`) is plumbing too.
 */
const PLUMBING_KEYS = new Set([
  "authorshipMode",
  "materialized",
  "sessionSource",
  "sessionBoundBy",
  "sessionBindPending",
  "agentUserId",
  "expectedLabel",
  "expectedKey",
  "policyReason",
  "governanceReason",
  // The proposal's own target — the card's header already names it.
  "entityId",
  // The space an entity create was placed in, resolved at filing time for the
  // materializer (`entities/create.ts`); the card names the space itself.
  "resolvedWorkspaceId",
  // The duplicate door's answer (`duplicateCheck`, beside a capture graph's
  // operations): the card draws it as the twin, never as a changed field.
  "duplicateCheck",
  // A session update's display-only name, and the goal it had when a goal
  // change was filed — the latter is drawn as the `goal` row's before
  // (`services/focus-sessions/session-update-goal.ts`).
  "sessionName",
  "previousGoal",
  // The acting owner a create door stamps on its payload, and the retry key
  // (ticket 1e193849 listed both to the founder): raw ids, never a change.
  "userId",
  "idempotencyKey",
  // The fingerprint a cell's approval is held to: checked, never read.
  "contentSha256",
]);

/** The rows that say which websites a cell reaches, and what that lets out. */
const CELL_SITES_LABELS: Readonly<Record<string, string>> = {
  keptExternalHosts: "Websites this cell can already reach",
  sites: "Websites this cell needs",
  newSites: "New ones",
  sitesNote: "What this means",
};

/** Keys the entity-shape walk above the fallback already turned into rows. */
const ENTITY_SHAPE_KEYS = new Set([
  "title",
  "description",
  "profileSlug",
  "documentId",
  "homeWorkspaceId",
  "deleteProperties",
  "properties",
  "notAdded",
]);

/** The person a request is for: approval reads as them, whoever approves. */
export interface ReadsAs {
  /** The reader of the card is that person. */
  you: boolean;
  /** Their name, when the pod can say it. */
  name: string | null;
}

export function buildProposalChanges(
  data: Record<string, unknown>,
  changeType: string,
  current?: {
    title?: string | null;
    preview?: string | null;
    type?: string | null;
    documentId?: string | null;
    homeWorkspaceId?: string | null;
    properties?: unknown;
  },
  /**
   * Durable before-snapshot persisted at proposal-creation time (entity updates).
   * Preferred over `current` so the diff survives approval/materialization and
   * concurrent edits. Absent on legacy proposals → `current` is used.
   */
  previousData?: ProposalPreviousData,
  options: {
    /**
     * Stamp `drift` on each update row (snapshot vs live). Only meaningful
     * BEFORE the proposal applies: once applied, the live row holds the
     * proposed value and every field would read as "changed since".
     */
    measureDrift?: boolean;
    /**
     * A non-entity target's values NOW, keyed as the payload names them (a
     * skill's `body`, `code`): the before of an update row nothing recorded.
     * Pass it only for a proposal not yet applied — once applied, the live
     * row holds the proposed value.
     */
    targetBefore?: Readonly<Record<string, unknown>>;
    /** Whose access a request that reads at approval reads with. */
    readsAs?: ReadsAs;
  } = {}
): ProposalReviewChange[] {
  // ── Space brief edit (`workspace/update_brief`) ─────────────────────────
  // The door (`services/space-brief-door.ts`) records the per-field diff it
  // computed from the stored brief, so the card shows each brief field that
  // changes with its before → after — not the opaque patch/brief bags the
  // generic fallback would emit. Labels go through the vocabulary door.
  if (data.operation === "update_brief" && Array.isArray(data.changes)) {
    return (data.changes as Array<Record<string, unknown>>).flatMap((c) => {
      if (typeof c?.field !== "string") return [];
      const before = c.before;
      const after = c.after;
      return [
        {
          path: `onboarding.${c.field}`,
          label: resolveSpaceBriefFieldLabel(c.field),
          operation:
            before === undefined
              ? ("create" as const)
              : after === undefined
                ? ("delete" as const)
                : ("update" as const),
          before,
          after,
          valueType: valueTypeOf(after ?? before),
        },
      ];
    });
  }

  // ── Switching an extension (`operation: "set_extension"`) ────────────────
  // What the switch says it will do (`planExtensionSwitch`), not its keys.
  if (data.operation === "set_extension" && typeof data.on === "boolean") {
    const state = (on: boolean) => (on ? "On" : "Off");
    return [
      {
        path: "extension",
        label: String(data.extensionName ?? data.slug),
        operation: "update" as const,
        before: state(!data.on),
        after: state(data.on),
        valueType: "string" as const,
      },
      ...(typeof data.preview === "string"
        ? [
            {
              path: "extension.preview",
              label: "What it does",
              operation: "create" as const,
              after: data.preview,
              valueType: "string" as const,
            },
          ]
        : []),
    ];
  }

  // ── Space template update with its preview (`workspace/update`,
  // `operation: "template_update"`) ─────────────────────────────────────
  // The filing door read what approving changes on THIS space
  // (`services/package-updates/space-update-preview.ts`): those rows, not
  // the whole package's definition bag the generic fallback would emit.
  if (data.operation === "template_update" && data.updatePreview) {
    const rows = spaceUpdatePreviewRows(keptPreview(data.updatePreview));
    if (rows) return rows;
  }

  const changes: ProposalReviewChange[] = [];
  const operation =
    changeType === "delete"
      ? "delete"
      : changeType === "create"
        ? "create"
        : "update";

  // Before-state lookup so update diffs show before→after (not just after).
  // Source of truth: the persisted `previousData` snapshot when present (durable),
  // otherwise the live `current` entity columns (legacy fallback).
  const snapshotProps =
    previousData?.properties && typeof previousData.properties === "object"
      ? previousData.properties
      : undefined;
  const currentProps =
    current?.properties && typeof current.properties === "object"
      ? (current.properties as Record<string, unknown>)
      : {};
  // A live empty is unknown, never "was empty" (see `ProposalReviewChange.before`).
  const targetBeforeFor = (key: string): unknown =>
    operation === "update"
      ? (options.targetBefore?.[key] ?? undefined)
      : undefined;
  const beforeFor = (key: string): unknown => {
    if (operation !== "update") return undefined;
    if (previousData) {
      // The snapshot stores keys as title/description/profileSlug/documentId.
      // A recorded `null` passes through: it is "was empty", like a property's.
      const snapValue = previousData[key as keyof typeof previousData];
      if (snapValue !== undefined) return snapValue;
    }
    if (!current) return targetBeforeFor(key);
    if (key === "title") return current.title ?? undefined;
    if (key === "description") return current.preview ?? undefined;
    if (key === "profileSlug") return current.type ?? undefined;
    return undefined;
  };

  // ── DRIFT: has the field moved since the snapshot was taken? ─────────────
  // Two sides, each either READ or ABSENT. A side is read when its record is
  // in hand: the snapshot recorded this field (a stored `null` IS a reading —
  // "was empty"), or the live row was readable and carries this column. Only
  // two readings are compared; one missing side is `unknown`, never a guess.
  const measureDrift = options.measureDrift === true && operation === "update";
  const LIVE_COLUMN: Record<string, keyof NonNullable<typeof current>> = {
    title: "title",
    description: "preview",
    profileSlug: "type",
    documentId: "documentId",
  };
  const driftOf = (
    snapshot: { read: boolean; value?: unknown },
    live: { read: boolean; value?: unknown }
  ): ProposalFieldDrift => {
    if (!snapshot.read || !live.read) return "unknown";
    return sameFieldValue(snapshot.value, live.value)
      ? "unchanged"
      : "changed_since";
  };
  const topLevelDrift = (key: string): ProposalFieldDrift => {
    const snapValue = previousData?.[key as keyof ProposalPreviousData];
    const column = LIVE_COLUMN[key];
    return driftOf(
      { read: snapValue !== undefined, value: snapValue },
      {
        read: !!current && !!column && column in current,
        value: current && column ? current[column] : undefined,
      }
    );
  };
  const liveProps =
    current?.properties && typeof current.properties === "object"
      ? (current.properties as Record<string, unknown>)
      : undefined;
  const propertyDrift = (key: string): ProposalFieldDrift =>
    driftOf(
      {
        read: !!snapshotProps && Object.hasOwn(snapshotProps, key),
        value: snapshotProps?.[key],
      },
      // The live row was read: a key it lacks is a READING ("empty now").
      { read: !!liveProps, value: liveProps?.[key] }
    );

  // A template that would leave something out says it before the yes.
  if (Array.isArray(data.notAdded) && data.notAdded.length > 0)
    changes.push({
      path: "notAdded",
      label: "Not added",
      operation,
      after: data.notAdded,
      valueType: "array",
    });

  for (const key of ["title", "description", "profileSlug", "documentId"]) {
    if (data[key] !== undefined) {
      changes.push({
        path: key,
        label: labelFromPath(key),
        operation,
        before: beforeFor(key),
        after: data[key],
        valueType: valueTypeOf(data[key]),
        ...(measureDrift ? { drift: topLevelDrift(key) } : {}),
      });
    }
  }

  // The space a pod-wide record is filed for (`null` clears it). The before is
  // the snapshot's (`null` = was in none), else, while nothing has applied, the
  // live home; the client names both and never shows the id.
  if (data.homeWorkspaceId !== undefined) {
    changes.push({
      path: "homeWorkspaceId",
      label: "Filed in",
      operation,
      before:
        operation !== "update"
          ? undefined
          : previousData?.homeWorkspaceId !== undefined
            ? previousData.homeWorkspaceId
            : options.measureDrift
              ? (current?.homeWorkspaceId ?? undefined)
              : undefined,
      after: data.homeWorkspaceId,
      valueType: valueTypeOf(data.homeWorkspaceId),
    });
  }

  // The BODY a create brings is what the reviewer approves first. `content`
  // stays in NON_ENTITY_INFRA_KEYS (a byte-identical cross-repo twin), so the
  // fallback never emits it: it is emitted HERE, once, for a create only. Live
  // (proposal 1e193849): a document create listed its url and type but not
  // its body, and read as an empty document. The full text rides the row, as
  // every other value does; each surface folds a long value when it draws it.
  if (
    operation === "create" &&
    typeof data.content === "string" &&
    data.content.trim() !== ""
  ) {
    changes.push({
      path: "content",
      label: labelFromPath("content"),
      operation,
      after: data.content,
      valueType: "string",
    });
  }

  // A proposal WITH a property snapshot never reads the live row for a before:
  // a recorded key (a stored `null` = "was empty") is the snapshot's; a key the
  // snapshot did not record (a legacy capture that dropped absent keys, or a key
  // a revision added) is UNKNOWN — substituting today's value would show a
  // stale "before" with no mark. Only a proposal with NO snapshot (legacy)
  // falls back to the live value, as before.
  const beforePropFor = (key: string): unknown => {
    if (operation !== "update") return undefined;
    if (snapshotProps) {
      return Object.hasOwn(snapshotProps, key) ? snapshotProps[key] : undefined;
    }
    // A live empty is not a RECORDED empty: `null` on the wire means only the
    // latter (see `ProposalReviewChange.before`), so the live read never emits it.
    return currentProps[key] ?? undefined;
  };

  const properties =
    data.properties && typeof data.properties === "object"
      ? (data.properties as Record<string, unknown>)
      : {};
  for (const [key, value] of Object.entries(properties)) {
    changes.push({
      path: `properties.${key}`,
      label: labelFromPath(key),
      operation,
      before: beforePropFor(key),
      after: value,
      valueType: valueTypeOf(value),
      ...(measureDrift ? { drift: propertyDrift(key) } : {}),
    });
  }

  // A cleared property is a removal of THAT field, with what it held, never a
  // row listing raw keys. A key the same patch also sets is a set (the write
  // deletes first, then merges).
  if (operation === "update" && Array.isArray(data.deleteProperties)) {
    for (const key of data.deleteProperties) {
      if (typeof key !== "string" || Object.hasOwn(properties, key)) continue;
      changes.push({
        path: `properties.${key}`,
        label: labelFromPath(key),
        operation: "delete",
        before: beforePropFor(key),
        valueType: valueTypeOf(beforePropFor(key)),
      });
    }
  }

  // The ONE nested key this builder promotes (see the block after the fallback).
  // Resolved BEFORE the fallback because the fallback needs to know whether the
  // promotion will fire — not to reorder the pushes, which must stay as they are.
  const allowedHosts = (
    data.metadata && typeof data.metadata === "object"
      ? (data.metadata as Record<string, unknown>)
      : {}
  )["allowedHosts"];
  const promotesAllowedHosts = Array.isArray(allowedHosts);
  // A box skill's declaration (0356): its packages and the hosts the script
  // may reach are what the person approves besides the code — promoted the
  // same way, parsed by the one box rule (a malformed bag stays raw).
  const boxDeclaration =
    data.executionMode === "box"
      ? parseBoxDeclaration(
          (data.metadata && typeof data.metadata === "object"
            ? (data.metadata as Record<string, unknown>)
            : {})["box"]
        )
      : null;
  const promotesBox = boxDeclaration?.ok === true;
  // `readOnly: true` on a skill: once approved, every agent run of it skips
  // review (the gate's read-only short-circuit). Named as that consequence.
  const promotesReadOnly =
    declaredReadOnly(
      data.metadata && typeof data.metadata === "object"
        ? (data.metadata as Record<string, unknown>)
        : null
    ) === true;

  // The playbook STRUCTURE keys, promoted for the same reason (see the block
  // after the allowedHosts promotion): resolved here so the fallback can skip
  // the raw copies it would otherwise also emit.
  const promotedStages = readPromotedStages(data.stages);
  const promotesScope = typeof data.scope === "string" && data.scope !== "";
  // An HTML page's declared reads, its placement as a cell, and what a
  // publish freezes onto the public web (decision D2): promoted as readable
  // rows; the raw copies would be duplicates.
  const pageRows = htmlPageReviewRows(data, options.readsAs);

  // Generic fallback: one change per non-infra top-level key the entity-shape
  // walk above did not cover (no "properties." prefix). It used to run ONLY
  // when `changes` was still empty, so a payload with one entity-shape key
  // (a session update renaming its title AND rewriting its criteria and
  // expected outputs) showed the title and hid everything else. It now runs
  // for every payload, skipping the keys already emitted and pod plumbing.
  for (const [key, value] of Object.entries(data)) {
    if (NON_ENTITY_INFRA_KEYS.has(key)) continue;
    if (ENTITY_SHAPE_KEYS.has(key)) continue;
    if (PLUMBING_KEYS.has(key) || key.startsWith("_")) continue;
    if (value === undefined) continue;
    // `metadata` is NOT in NON_ENTITY_INFRA_KEYS and must not be added to it:
    // that Set is a byte-identical cross-repo duplicate of synap-app's
    // `INFRA_KEYS`, and a one-sided edit forks it. Suppress the bag HERE, and
    // only when the promoted `metadata.allowedHosts` row below will actually
    // render it — otherwise a metadata-only payload with no hosts would lose
    // its last visible key and the card would go blank, which is worse than
    // opaque. When the promotion fires, this blob is a strict duplicate of it
    // plus noise (marketSource baselines, run counters) — the exact thing the
    // promotion exists to displace.
    if (
      key === "metadata" &&
      (promotesAllowedHosts || promotesBox || promotesReadOnly)
    )
      continue;
    // Promoted below as readable rows; the raw copy would be a duplicate.
    if (key === "stages" && promotedStages) continue;
    if (key === "scope" && promotesScope) continue;
    if (pageRows.replaces.has(key)) continue;
    changes.push({
      path: key,
      // The sites a cell's new source keeps reaching (`stampCellDefinePayload`):
      // said as that, a permission, not as one more field.
      label: CELL_SITES_LABELS[key] ?? labelFromPath(key),
      operation,
      before:
        key === "goal" && operation === "update" && "previousGoal" in data
          ? data.previousGoal
          : targetBeforeFor(key),
      after: value,
      valueType: valueTypeOf(value),
    });
  }

  // ── Egress: the ONE nested key promoted to its own change row ──────────────
  //
  // A `skill.update` proposal that widens `metadata.allowedHosts` is the single
  // most consequential skill edit a reviewer can approve — it is what decides
  // which hosts the (default-deny) sandbox will let that skill reach. It reached
  // the card as NOTHING: the top-level loop only walks
  // title/description/profileSlug/documentId, and the generic fallback fires
  // only when `changes` is still empty AND would emit the whole opaque
  // `metadata` bag (marketSource baselines, run counters) as one blob.
  //
  // Pushed AFTER the fallback on purpose: pushing it before would make
  // `changes.length === 0` false and suppress the fallback entirely, silently
  // erasing every other key of a metadata-carrying payload from the card.
  //
  // So promote exactly this key, and nothing else in the bag. `before` is the
  // skill's list now when the caller read the row (`targetBefore`); otherwise
  // it stays undefined, and the card renders an unknown previous value
  // honestly rather than implying the list was empty.
  if (promotesAllowedHosts) {
    const metadataNow = targetBeforeFor("metadata");
    changes.push({
      path: "metadata.allowedHosts",
      // Say what the row IS, not just what it holds. Rendered with the generic
      // "~" badge among description edits, "External hosts" reads as one more
      // field; naming the sandbox allowlist is what tells the reviewer they are
      // approving an EGRESS widen. This is a builder literal describing a FIELD
      // (not an object kind / action / status), so `@synap-core/types/vocabulary`
      // does not apply — there is no domain token here to resolve.
      label: "External hosts (sandbox allowlist)",
      operation,
      before:
        metadataNow && typeof metadataNow === "object"
          ? ((metadataNow as Record<string, unknown>).allowedHosts ?? undefined)
          : undefined,
      after: allowedHosts,
      valueType: valueTypeOf(allowedHosts),
    });
  }

  // ── Box declaration: what the script installs and may reach ───────────────
  // Field labels (not object kinds / actions / statuses), like the allowlist
  // row above: no vocabulary token to resolve.
  if (boxDeclaration?.ok) {
    const box = boxDeclaration.box;
    const rows: Array<[string, string, unknown]> = [
      [
        "metadata.box.runtime",
        "Runs in a box on your computer",
        `${box.language}, ${box.entrypoint}, up to ${Math.round(box.limits.wallSeconds / 60)} min, ${box.limits.memoryMb} MB memory`,
      ],
      [
        "metadata.box.packages",
        "Packages installed in the box",
        box.packages.length
          ? box.packages.map((p) => `${p.name}==${p.version}`)
          : "None",
      ],
      [
        "metadata.box.hosts",
        "Hosts it may reach (box allowlist)",
        box.hosts.length ? box.hosts : "None: no network while it runs",
      ],
    ];
    for (const [path, label, after] of rows) {
      changes.push({
        path,
        label,
        operation,
        before: undefined,
        after,
        valueType: valueTypeOf(after),
      });
    }
  }

  // Field label, like the rows above: no vocabulary token to resolve. First on
  // the card: approving it lets every later agent run skip review.
  if (promotesReadOnly) {
    changes.unshift({
      path: "metadata.readOnly",
      label: "Runs without review once approved",
      operation,
      before: undefined,
      after: "Yes: declared read-only, so every agent run skips review",
      valueType: "string",
    });
  }

  // ── The rest of a promoted bag: one row per key ────────────────────────────
  // The raw `metadata` row is skipped when a promotion fires, so every other
  // key it carries (a `readOnly` that makes every agent run automatic, for
  // one) gets its own row: a promotion displaces the blob, never what is in it.
  if (promotesAllowedHosts || promotesBox || promotesReadOnly) {
    const promoted = new Set([
      ...(promotesAllowedHosts ? ["allowedHosts"] : []),
      ...(promotesBox ? ["box"] : []),
      ...(promotesReadOnly ? ["readOnly"] : []),
    ]);
    for (const [key, value] of Object.entries(
      data.metadata as Record<string, unknown>
    )) {
      if (promoted.has(key) || value === undefined) continue;
      changes.push({
        path: `metadata.${key}`,
        label: labelFromPath(key),
        operation,
        before: undefined,
        after: value,
        valueType: valueTypeOf(value),
      });
    }
  }

  // ── Playbook structure: `scope` and `stages` promoted to their own rows ────
  //
  // A playbook create/update proposal carries `description` — an entity-shape
  // key — so the loop above emits ONE row and the generic fallback never fires:
  // the reviewer approving a METHOD saw its description and nothing else, not
  // whether it is a session template or a project method (`scope`), nor the
  // stages a project will walk. Pushed AFTER the fallback for the reason the
  // allowedHosts row is: pushing earlier would suppress the fallback.
  //
  // Real content only, never a hand-written label map: the scope VALUE goes
  // through `humanizeToken` (the vocabulary door for any token); a stage row's
  // label is the stage's OWN name (content the author wrote), and its value is
  // the stage's own goal.
  if (promotesScope) {
    changes.push({
      path: "scope",
      label: labelFromPath("scope"),
      operation,
      before: undefined,
      after: humanizeToken(data.scope as string),
      valueType: "string",
    });
  }
  if (promotedStages) {
    // A stage's goal now, matched by its key (a pending update whose target
    // the caller read): the row reads before → after, not only the new goal.
    // With the stages read now, only what changes gets a row: a stage whole-
    // equal to its current self is left out, a new key is a create, and a
    // current key the list no longer holds is a delete. Without that read
    // every stage is shown, as nothing can be compared.
    const rawNow = targetBeforeFor("stages");
    const stagesNow = readPromotedStages(rawNow);
    const rawProposed = data.stages as unknown[];
    promotedStages.forEach((stage, i) => {
      const at =
        stage.key && stagesNow
          ? stagesNow.findIndex((s) => s.key === stage.key)
          : -1;
      if (at >= 0 && sameFieldValue((rawNow as unknown[])[at], rawProposed[i]))
        return;
      const now = at >= 0 ? stagesNow![at] : undefined;
      const goal = stage.goal ?? stage.description ?? null;
      changes.push({
        path: `stages.${stage.key ?? i}`,
        label:
          stage.name ??
          (stage.key
            ? humanizeToken(stage.key)
            : `${labelFromPath("stage")} ${i + 1}`),
        operation: stagesNow && !now ? "create" : operation,
        before: now ? (now.goal ?? now.description) : undefined,
        after: goal,
        valueType: valueTypeOf(goal),
      });
    });
    if (stagesNow) {
      const proposedKeys = new Set(promotedStages.map((s) => s.key));
      for (const now of stagesNow) {
        if (!now.key || proposedKeys.has(now.key)) continue;
        const before = now.goal ?? now.description ?? null;
        changes.push({
          path: `stages.${now.key}`,
          label: now.name ?? humanizeToken(now.key),
          operation: "delete",
          before,
          after: undefined,
          valueType: valueTypeOf(before),
        });
      }
    }
  }

  for (const row of pageRows.rows) {
    changes.push({
      ...row,
      operation,
      before: undefined,
      valueType: valueTypeOf(row.after),
    });
  }

  // A delete's values are what it REMOVES: each is the row's `before`, and
  // there is no next value. The pushes above write the payload value as
  // `after` (a create's and an update's shape), so a delete is turned over
  // here, once. Live (proposal f15b68ae, 2026-10-28): a link delete carried
  // every value in `after`; pod-admin drew each row "empty removed" and the
  // desktop "unknown", and the founder could not tell what was deleted.
  if (operation === "delete") {
    return changes.map(({ after, ...row }) =>
      row.operation === "delete" && row.before === undefined
        ? { ...row, before: after }
        : { ...row, after }
    );
  }
  return changes;
}

/**
 * Field equality for drift: `undefined` and `null` are both "empty" (the
 * snapshot stores `null`, a live JSONB bag simply lacks the key); everything
 * else compares structurally, key order ignored.
 */
function sameFieldValue(a: unknown, b: unknown): boolean {
  return stableStringify(a ?? null) === stableStringify(b ?? null);
}

/** The fields of a stage the review card shows — everything else stays in `data`. */
interface PromotedStage {
  key?: string;
  name?: string;
  goal?: string;
  description?: string;
}

/**
 * A payload's `stages`, when it is a list of stage OBJECTS (a playbook's or a
 * session's phases). Anything else — absent, not an array, an array of scalars —
 * is left to the generic fallback untouched. Narrows, never trusts: `data` is
 * the stored request payload.
 */
function readPromotedStages(value: unknown): PromotedStage[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  if (!value.every((s) => s && typeof s === "object" && !Array.isArray(s))) {
    return null;
  }
  const str = (v: unknown): string | undefined =>
    typeof v === "string" && v.trim() !== "" ? v : undefined;
  return value.map((raw) => {
    const s = raw as Record<string, unknown>;
    return {
      key: str(s.key),
      name: str(s.name),
      goal: str(s.goal),
      description: str(s.description),
    };
  });
}

/** What one declared reads list says, as words (`describeDeclaredRead`). */
function declaredReadsAsWords(raw: unknown): string[] | null {
  const parsed = parseDeclaredReads(raw);
  return parsed.ok ? parsed.value.map(describeDeclaredRead) : null;
}

/**
 * The review rows of an HTML page (surfaces review D2 / S2, security M2):
 *   - a page made (`document/create` `type: "html"`, `surface/create` body
 *     html): what it reads, or that it declares nothing and so reads
 *     everything the viewer can see; and when approving also PLACES it as a
 *     cell (`placeAs`);
 *   - a page published (`share/create` with `pageReads`): which reads will be
 *     frozen onto the public web, which the publish door will not run, or
 *     that it declares nothing (an empty public snapshot);
 *   - records published into a site (`op: "publish_records"`): each record, by
 *     the id the pod resolves for this reader, with its version and fields;
 *   - charts published into a site (`op: "publish_charts"`): each chart, and
 *     whether the public keeps reading it live;
 *   - a publication (`op: "publish"`): what goes public, in which version, and
 *     that anyone with the link can read it;
 *   - a copy of a view for one person (`op: "share_view"`): who, and what goes.
 * Field labels (not domain tokens), like the egress rows: no vocabulary door.
 * `replaces`: the raw payload keys these rows stand for.
 */
function htmlPageReviewRows(
  data: Record<string, unknown>,
  readsAs: ReadsAs = { you: false, name: null }
): {
  rows: Array<{ path: string; label: string; after: unknown }>;
  replaces: Set<string>;
} {
  const rows: Array<{ path: string; label: string; after: unknown }> = [];
  const replaces = new Set<string>();
  const spec =
    data.spec && typeof data.spec === "object" && !Array.isArray(data.spec)
      ? (data.spec as Record<string, unknown>)
      : null;
  const isPage = data.type === "html" || data.body === "html";
  if (isPage) {
    const raw = data.type === "html" ? data.reads : spec?.reads;
    const words =
      raw === undefined || raw === null ? null : declaredReadsAsWords(raw);
    rows.push({
      path: "reads",
      label: "What this page reads",
      after:
        raw === undefined || raw === null
          ? "It declares no reads, so it can read anything you can see"
          : words && words.length > 0
            ? words
            : words
              ? "Nothing: it declares that it reads nothing"
              : raw,
    });
    if (data.type === "html") replaces.add("reads");
  }
  if (data.placeAs !== undefined && data.placeAs !== null) {
    rows.push({
      path: "placeAs",
      label: "Also placed as a cell",
      after: "Approving also places this page as a cell where it was asked",
    });
    replaces.add("placeAs");
  }
  // A copy of a view for one person (`share/create`, `op: "share_view"`): who
  // gets it and exactly what of it goes. `columns` holds the same list as keys.
  const copy =
    data.op === "share_view" && data.copy && typeof data.copy === "object"
      ? (data.copy as Record<string, unknown>)
      : null;
  if (copy) {
    const columns = Array.isArray(copy.columns) ? copy.columns : [];
    const leftOut = Array.isArray(copy.leftOut) ? copy.leftOut : [];
    rows.push(
      { path: "inviteEmail", label: "Sent to", after: data.inviteEmail },
      { path: "viewName", label: "A copy of", after: data.viewName },
      {
        path: "copy.rows",
        label: "Rows now (read again when you approve)",
        after:
          copy.more === true
            ? `The first ${String(copy.rows)}; the view has more`
            : copy.rows,
      },
      { path: "copy.columns", label: "Columns sent", after: columns }
    );
    if (leftOut.length > 0) {
      rows.push({
        path: "copy.leftOut",
        label: "Not sent (private, or points to other records)",
        after: leftOut,
      });
    }
    for (const key of [
      "op",
      "audience",
      "resourceType",
      "resourceId",
      "workspaceId",
      "viewName",
      "viewFingerprint",
      "inviteEmail",
      "columns",
      "copy",
    ]) {
      replaces.add(key);
    }
  }
  if (data.op === "publish_records" && Array.isArray(data.records)) {
    rows.push(
      {
        path: "total",
        label: "In all",
        after:
          data.records.length === 1
            ? "1 item goes public"
            : `${data.records.length} items go public`,
      },
      {
        path: "audience",
        label: "Who can read them",
        after: "Anyone who opens the site",
      }
    );
    (data.records as Array<Record<string, unknown>>).forEach((r, i) => {
      const fields = Array.isArray(r.publicFields) ? r.publicFields : [];
      const text =
        typeof r.versionNumber === "number"
          ? `Version ${r.versionNumber}, ${r.versionReleased === true ? "released" : "not released"}`
          : "No text";
      rows.push(
        {
          path: `entityIds.${i}`,
          label: `Record ${i + 1}`,
          after: r.entityId,
        },
        {
          path: `records.${i}`,
          label: "Goes public",
          after: `${text}. ${fields.length > 0 ? `Fields: ${fields.join(", ")}` : "No fields"}`,
        }
      );
    });
    for (const key of [
      "op",
      "audience",
      "resourceType",
      "siteId",
      "entityIds",
      "records",
      "workspaceId",
    ]) {
      replaces.add(key);
    }
  }
  if (data.op === "configure_site" && Array.isArray(data.metadataFields)) {
    const said: Record<string, string> = {
      title: "its name",
      description: "its description",
    };
    const shown = (data.metadataFields as string[])
      .map((field) => said[field] ?? field)
      .join(", ");
    rows.push({
      path: "metadataFields",
      label: "Shown of the project",
      after: shown ? shown[0]!.toUpperCase() + shown.slice(1) : "Nothing",
    });
    replaces.add("metadataFields");
    replaces.add("metadataFingerprint");
  }
  if (
    data.op === "publish_charts" &&
    Array.isArray(data.charts) &&
    data.charts.every((c) => typeof c?.fingerprint === "string")
  ) {
    rows.push(
      {
        path: "total",
        label: "In all",
        after:
          data.charts.length === 1
            ? "1 chart goes public"
            : `${data.charts.length} charts go public`,
      },
      {
        path: "audience",
        label: "Who can see them",
        after: "Anyone who opens the site",
      }
    );
    const who = readsAs.you
      ? "you"
      : (readsAs.name ?? "the person it was asked for");
    const access = readsAs.you
      ? "your access"
      : readsAs.name
        ? `${readsAs.name}'s access`
        : `the access of ${who}`;
    (data.charts as Array<Record<string, unknown>>).forEach((c, i) => {
      const at = (key: string) => `charts.${i}.${key}`;
      rows.push(
        {
          path: at("title"),
          label: `Chart ${i + 1}`,
          after: c.title ?? "A chart with no name",
        },
        {
          path: at("slug"),
          label: "Its address on the site",
          after: c.slug ?? "Made when it is published",
        },
        {
          path: at("mode"),
          label: "Numbers",
          after:
            c.mode === "live"
              ? `Stays live: the public sees the numbers and labels of the moment, read with ${access}, until it is taken off the site`
              : c.reads === null
                ? "A fixed copy of the numbers and labels it holds"
                : `A fixed copy of its numbers and labels, read with ${access} when it is approved`,
        }
      );
      if (c.reads !== null) {
        rows.push({
          path: at("reads"),
          label: "Reads",
          after:
            c.reads === "*"
              ? `Every record ${who} can see in the space`
              : c.reads,
        });
      }
      if (Array.isArray(c.settings) && c.settings.length > 0) {
        rows.push({
          path: at("settings"),
          label: "Settings",
          after: c.settings,
        });
      }
    });
    for (const key of [
      "op",
      "audience",
      "resourceType",
      "siteId",
      "charts",
      "workspaceId",
    ]) {
      replaces.add(key);
    }
  }
  if (
    data.op === "publish" &&
    typeof data.publicationFingerprint === "string"
  ) {
    const fields = Array.isArray(data.publicFields) ? data.publicFields : [];
    rows.push(
      { path: "publicTitle", label: "Goes public", after: data.publicTitle },
      {
        path: "audience",
        label: "Who can read it",
        after: "Anyone with the link",
      },
      {
        path: "versionNumber",
        label: "Version",
        after:
          typeof data.versionNumber === "number"
            ? `Version ${data.versionNumber}, ${data.versionReleased === true ? "released" : "not released"}`
            : "None: it has no saved text",
      },
      {
        path: "publicFields",
        label: "Fields shown",
        after: fields.length > 0 ? fields : "None",
      }
    );
    for (const key of [
      "op",
      "audience",
      "resourceType",
      "resourceId",
      "resolvedResourceType",
      "resolvedResourceId",
      "workspaceId",
      "publicTitle",
      "versionId",
      "versionNumber",
      "versionReleased",
      "publicFields",
      "publicationFingerprint",
    ]) {
      replaces.add(key);
    }
  }
  const pageReads =
    data.pageReads && typeof data.pageReads === "object"
      ? (data.pageReads as {
          public?: unknown;
          withheld?: unknown;
          undeclared?: unknown;
        })
      : null;
  if (pageReads) {
    replaces.add("pageReads");
    replaces.add("pageFingerprint");
    if (pageReads.undeclared === true) {
      rows.push({
        path: "pageReads.public",
        label: "Frozen onto the public page",
        after:
          "Nothing: the page declares no reads, so its public copy holds no data",
      });
    } else {
      const pub = Array.isArray(pageReads.public) ? pageReads.public : [];
      rows.push({
        path: "pageReads.public",
        label: "Frozen onto the public page",
        after: pub.length > 0 ? pub : "Nothing",
      });
      const withheld = Array.isArray(pageReads.withheld)
        ? pageReads.withheld
        : [];
      if (withheld.length > 0) {
        rows.push({
          path: "pageReads.withheld",
          label: "Not published (the publish door refuses these reads)",
          after: withheld,
        });
      }
    }
  }
  return { rows, replaces };
}
