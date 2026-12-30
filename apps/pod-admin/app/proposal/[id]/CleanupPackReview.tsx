"use client";

/**
 * A CLEANUP PACK, reviewed item by item (pod health W3 lane E). The change
 * view of a `pod_hygiene/cleanup_pack` request on its own page: the pack's
 * ONE decision (Approve / Reject) stays the request's decision bar; this
 * draws each item and its own door.
 *
 *   waiting   each row: its subject (a door to its page), why (the caption
 *             and the analysis claim), and ONE menu holding its decision:
 *             Apply (the default),
 *             Leave out (`proposals.rejectItem`), Keep as it is (`rejectItem`
 *             with `accepted`: never proposed again). An item only a
 *             person's approval applies is marked. The measured facts of
 *             every item sit behind ONE toggle, so a row carries one control
 *             (the screen budget: rules/surfaces).
 *   applied   each row wears what the pod recorded (applied, refused with
 *             its reason, being undone, undone, left out); an applied item
 *             whose action has an undo offers Undo (`proposals.revertItem`).
 *
 * An update pack (`entity/update_pack`, `update-pack-model.ts`) is drawn by
 * the same rows: each item's change as its why, Apply or Leave out. So is a
 * removal of many records (`entity/delete_pack`, `delete-pack-model.ts`): what
 * goes and what stays first, then a sample, the rest a hundred at a time.
 *
 * A pack with no readable item is a failed read, never an empty one.
 */

import { resolveRecordKind } from "@synap-core/types/vocabulary";
import { useState } from "react";
import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
} from "@heroui/react";
import { ArrowRight, ChevronDown, Sparkles, UserCheck } from "lucide-react";
import { trpc } from "../../../lib/trpc";
import { kindIcon, kindLabel } from "../../_lib/object/kind-icon";
import { StatusPill } from "../../(admin)/components/status-pill";
import { statusPillFor } from "../../(admin)/components/status-tone";
import {
  PACK_ROWS_SHOWN,
  PACK_ROWS_STEP,
  decisionWrite,
  rowOutcomeState,
  shownGroups,
  type CleanupPackReview as Review,
  type CleanupPackRow,
  type PackLink,
  type PackItemDecision,
} from "./cleanup-pack-model";
import { removalSpacesLine } from "./delete-pack-model";
import { proposalPageT } from "./copy";
import { LinkPicture } from "./LinkPicture";
import { ResourceRowError } from "../../(admin)/components/resource-row";
import { readableError } from "../../../lib/format";

type T = ReturnType<typeof proposalPageT>;

/** Each decision's catalog keys: its word, and what it does. */
const DECISION_WORDS = {
  apply: { label: "pack.decision.apply", hint: "pack.decisionHint.apply" },
  leave_out: {
    label: "pack.decision.leave_out",
    hint: "pack.decisionHint.leave_out",
  },
  keep: { label: "pack.decision.keep", hint: "pack.decisionHint.keep" },
} as const satisfies Record<PackItemDecision, { label: string; hint: string }>;
/** The same choices said of a record to delete. */
const REMOVAL_WORDS = {
  ...DECISION_WORDS,
  apply: {
    label: "removalPack.decision.delete",
    hint: "removalPack.decisionHint.delete",
  },
  leave_out: {
    label: "removalPack.decision.keep",
    hint: "removalPack.decisionHint.keep",
  },
} as const satisfies Record<PackItemDecision, { label: string; hint: string }>;

/** What the row's subject is: a record by its kind's own name, else the object. */
const subjectWord = (row: CleanupPackRow): string =>
  row.action === "update_entities" || row.action === "delete_entities"
    ? resolveRecordKind(row.subject.kind)
    : kindLabel(row.subject.kind);

function Subject({ row }: { row: CleanupPackRow }) {
  const Icon = kindIcon(row.subject.kind);
  const name = row.subject.name || subjectWord(row);
  return (
    <span className="flex min-w-0 items-center gap-2">
      <Icon
        aria-label={subjectWord(row)}
        className="h-3.5 w-3.5 shrink-0 text-foreground/55"
      />
      {row.href ? (
        <a
          href={row.href}
          data-pack-subject={row.ref}
          className="min-w-0 break-words type-caption text-foreground underline decoration-foreground/20 underline-offset-2 hover:decoration-foreground/60"
        >
          {name}
        </a>
      ) : (
        <span className="min-w-0 break-words type-caption text-foreground">
          {name}
        </span>
      )}
    </span>
  );
}

/**
 * `[source] ─ verb → [target]`: the ONE drawing of a link row. The source is
 * the row's subject; the connector says the verb in words (and is dashed when
 * the agent could not confirm the link); the target is a door to its page.
 */
function LinkLine({ row, link }: { row: CleanupPackRow; link: PackLink }) {
  return (
    <span
      data-pack-link={row.ref}
      className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1"
    >
      <Subject row={row} />
      <span className="flex shrink-0 items-center gap-1 type-meta text-foreground/65">
        <span
          aria-hidden
          className={
            link.doubtful
              ? "w-4 border-t border-dashed border-foreground/40"
              : "w-4 border-t border-foreground/40"
          }
        />
        {link.verb}
        <ArrowRight aria-hidden size={12} />
      </span>
      <span className="flex min-w-0 items-center gap-2">
        {link.target.href ? (
          <a
            href={link.target.href}
            data-pack-target={link.target.id}
            className="min-w-0 break-words type-caption text-foreground underline decoration-foreground/20 underline-offset-2 hover:decoration-foreground/60"
          >
            {link.target.name}
          </a>
        ) : (
          <span className="min-w-0 break-words type-caption text-foreground">
            {link.target.name}
          </span>
        )}
      </span>
    </span>
  );
}

/**
 * The item's measured facts, drawn when the reader asked for them (ONE
 * toggle for the whole pack, so a row carries one control). Unmeasured says
 * so, never 0.
 */
function Facts({ row, t }: { row: CleanupPackRow; t: T }) {
  if (row.facts.length === 0) return null;
  return (
    <dl
      data-pack-facts={row.ref}
      className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 type-meta"
    >
      {row.facts.map((f) => (
        <div key={f.key} className="contents">
          <dt className="text-foreground/60">{f.label}</dt>
          <dd className="break-words text-foreground/85">
            {f.value === null ? t("pack.notMeasured") : String(f.value)}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * The item's ONE decision control while the pack waits: its current choice,
 * and the menu to change it. Each change is written at once through the
 * pod's per-item door; the request is then read again.
 */
function DecisionMenu({
  proposalId,
  review,
  row,
  t,
}: {
  proposalId: string;
  review: Review;
  row: CleanupPackRow;
  t: T;
}) {
  const utils = trpc.useUtils();
  const reject = trpc.proposals.rejectItem.useMutation();
  const restore = trpc.proposals.restoreItem.useMutation();
  const [failed, setFailed] = useState(false);
  const pending = reject.isPending || restore.isPending;
  const choose = (to: PackItemDecision) => {
    const write = decisionWrite(row.decision, to);
    if (!write) return;
    setFailed(false);
    const settle = {
      // The disposition is the pod's: read the request again.
      onSuccess: () => void utils.proposals.invalidate(),
      onError: () => setFailed(true),
    };
    if (write.door === "restoreItem") {
      restore.mutate({ proposalId, itemRef: row.ref }, settle);
    } else {
      reject.mutate(
        {
          proposalId,
          itemRef: row.ref,
          ...(write.reasonCode ? { reasonCode: write.reasonCode } : {}),
        },
        settle
      );
    }
  };
  const name = row.subject.name || subjectWord(row);
  const words = review.removal ? REMOVAL_WORDS : DECISION_WORDS;
  return (
    <span className="flex shrink-0 items-center gap-2">
      {failed && (
        <span role="alert" className="type-meta text-status-down">
          {t("item.failed")}
        </span>
      )}
      <Dropdown placement="bottom-end">
        <DropdownTrigger>
          <Button
            size="sm"
            variant="flat"
            radius="md"
            data-pack-decision={row.decision}
            data-item-ref={row.ref}
            aria-label={t("pack.decisionMenu", { name })}
            className="h-7 min-w-0 px-2.5 type-meta"
            isLoading={pending}
            endContent={<ChevronDown aria-hidden size={13} />}
          >
            {t(words[row.decision].label)}
          </Button>
        </DropdownTrigger>
        <DropdownMenu
          aria-label={t("pack.decisionMenu", { name })}
          selectionMode="single"
          disallowEmptySelection
          selectedKeys={new Set([row.decision])}
          onAction={(key) => choose(String(key) as PackItemDecision)}
        >
          {review.decisions.map((d) => (
            <DropdownItem
              key={d}
              description={t(words[d].hint)}
              data-pack-choice={d}
            >
              {t(words[d].label)}
            </DropdownItem>
          ))}
        </DropdownMenu>
      </Dropdown>
    </span>
  );
}

/** Once applied: what the pod recorded for this item, and its Undo. */
function OutcomeMark({
  proposalId,
  row,
  t,
}: {
  proposalId: string;
  row: CleanupPackRow;
  t: T;
}) {
  const utils = trpc.useUtils();
  const revert = trpc.proposals.revertItem.useMutation();
  const [failed, setFailed] = useState(false);
  const state = rowOutcomeState(row);
  // The one status door: the outcome word's tone and label.
  const pill = statusPillFor(state);
  const undo = () => {
    setFailed(false);
    revert.mutate(
      { proposalId, ref: row.ref },
      {
        onSuccess: () => void utils.proposals.invalidate(),
        // Read again either way: a refused undo leaves the item applied,
        // a lapsed claim may have been taken by another undo.
        onError: () => {
          setFailed(true);
          void utils.proposals.invalidate();
        },
      }
    );
  };
  return (
    <span className="flex shrink-0 flex-wrap items-center gap-2">
      {failed && (
        <span role="alert" className="type-meta text-status-down">
          {t("pack.undoFailed")}
        </span>
      )}
      {pill ? (
        <span data-pack-outcome={state}>
          <StatusPill kind={pill.kind} label={pill.label} />
        </span>
      ) : (
        <span
          data-pack-outcome="applying"
          className="type-meta text-foreground/60"
        >
          {t("pack.applying")}
        </span>
      )}
      {row.canUndo && (
        <Button
          size="sm"
          variant="light"
          radius="md"
          data-verb="undo-item"
          data-item-ref={row.ref}
          className="h-7 min-w-0 px-2 type-meta"
          isLoading={revert.isPending}
          onPress={undo}
        >
          {t("pack.undo")}
        </Button>
      )}
    </span>
  );
}

function PackRow({
  proposalId,
  review,
  row,
  showFacts,
  t,
}: {
  proposalId: string;
  review: Review;
  row: CleanupPackRow;
  showFacts: boolean;
  t: T;
}) {
  const refused =
    row.outcome?.outcome === "refused"
      ? readableError(row.outcome.reason)
      : undefined;
  return (
    <li data-pack-item={row.ref} className="flex min-w-0 flex-col gap-1 py-2.5">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1">
        {row.link ? (
          <LinkLine row={row} link={row.link} />
        ) : (
          <Subject row={row} />
        )}
        {review.decidable ? (
          <DecisionMenu
            proposalId={proposalId}
            review={review}
            row={row}
            t={t}
          />
        ) : review.applied || row.outcome ? (
          /* A failed approval may still have applied some items: what the
             pod recorded is said; Undo only on an applied pack. */
          <OutcomeMark proposalId={proposalId} row={row} t={t} />
        ) : null}
      </div>
      {row.reasonLine && (
        <p className="pl-5 type-meta text-foreground/75">{row.reasonLine}</p>
      )}
      {refused && <p className="pl-5 type-meta text-status-down">{refused}</p>}
      {review.applied &&
        row.decision === "keep" &&
        rowOutcomeState(row) === "skipped_by_reviewer" && (
          <p className="pl-5 type-meta text-foreground/60">
            {t("pack.keptAfter")}
          </p>
        )}
      {(row.humanOnly && review.decidable) || row.origin === "analysis" ? (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-0.5 pl-5 type-meta text-foreground/65">
          {row.humanOnly && review.decidable && (
            <span data-pack-human-only="" className="flex items-center gap-1">
              <UserCheck aria-hidden size={12} />
              {t("pack.humanOnly")}
            </span>
          )}
          {row.origin === "analysis" && (
            <span className="flex items-center gap-1">
              <Sparkles aria-hidden size={12} />
              {t("pack.fromAnalysis")}
            </span>
          )}
        </p>
      ) : null}
      {showFacts && row.facts.length > 0 && (
        <div className="pl-5">
          <Facts row={row} t={t} />
        </div>
      )}
    </li>
  );
}

/** The counts under the heading: what approving applies, or what it did. */
function Glance({ review, t }: { review: Review; t: T }) {
  const parts: string[] = [];
  if (review.applied) {
    const count = (o: string) =>
      review.rows.filter((r) => r.outcome?.outcome === o).length;
    const applied = count("applied");
    const refused = count("refused");
    const undone = count("reverted");
    if (applied > 0) parts.push(t("pack.receiptApplied", { n: applied }));
    if (refused > 0) parts.push(t("pack.receiptRefused", { n: refused }));
    if (undone > 0) parts.push(t("pack.receiptUndone", { n: undone }));
  } else {
    parts.push(
      t("pack.glance", { apply: review.willApply, total: review.total })
    );
  }
  if (review.leftOut > 0)
    parts.push(t("pack.glanceLeftOut", { n: review.leftOut }));
  if (review.kept > 0) parts.push(t("pack.glanceKept", { n: review.kept }));
  if (parts.length === 0) return null;
  return (
    <p data-pack-glance="" className="type-meta text-foreground/70">
      {parts.map((part, i) => (
        <span key={part}>
          {i > 0 && <span aria-hidden> · </span>}
          {part}
        </span>
      ))}
    </p>
  );
}

/** The spaces a removal spans, by the names this reader may see. */
function RemovalSpaces({
  spaces,
}: {
  spaces: NonNullable<Review["removal"]>["spaces"];
}) {
  const listed = trpc.workspaces.list.useQuery(
    { includeArchived: true },
    { retry: false }
  );
  const names = listed.data
    ? new Map(listed.data.map((s) => [s.id, s.name]))
    : null;
  return (
    <p data-removal-spaces="" className="type-caption text-foreground/80">
      {removalSpacesLine(spaces, names)}
    </p>
  );
}

/** Puts back what a removal that never finished did delete. */
function UndoRemoval({ proposalId, t }: { proposalId: string; t: T }) {
  const utils = trpc.useUtils();
  const revert = trpc.proposals.revert.useMutation();
  const [failed, setFailed] = useState(false);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        size="sm"
        variant="flat"
        radius="md"
        data-verb="undo-removal"
        data-item-ref={proposalId}
        isLoading={revert.isPending}
        onPress={() => {
          setFailed(false);
          revert.mutate(
            { proposalId },
            {
              onSuccess: () => void utils.proposals.invalidate(),
              onError: () => {
                setFailed(true);
                void utils.proposals.invalidate();
              },
            }
          );
        }}
      >
        {t("pack.undo")}
      </Button>
      {failed && (
        <span role="alert" className="type-meta text-status-down">
          {t("pack.undoFailed")}
        </span>
      )}
    </div>
  );
}

export function CleanupPackReview({
  proposalId,
  review,
}: {
  proposalId: string;
  review: Review;
}) {
  const t = proposalPageT();
  const utils = trpc.useUtils();
  const [shown, setShown] = useState(PACK_ROWS_SHOWN);
  const [showFacts, setShowFacts] = useState(false);

  if (review.readFailed) {
    return (
      <section data-pack-read-failed="">
        <ResourceRowError
          message={t("pack.readFailed")}
          hint={
            <p className="type-meta text-foreground/75">
              {t("pack.readFailedHint")}
            </p>
          }
          onRetry={() => void utils.proposals.get.invalidate()}
        />
      </section>
    );
  }

  const groups = shownGroups(review.groups, shown);
  const hidden = review.rows.length - shown;
  return (
    <section
      aria-label={t("pack.count", { n: review.total })}
      data-cleanup-pack=""
      className="flex flex-col gap-2 rounded-lg bg-foreground/[0.03] px-4 py-3.5 ring-1 ring-inset ring-foreground/10"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h2 className="font-heading type-body font-medium text-foreground">
          {t("pack.count", { n: review.total })}
        </h2>
        {review.rows.some((r) => r.facts.length > 0) && (
          <Button
            size="sm"
            variant="light"
            data-pack-facts-toggle={showFacts ? "on" : "off"}
            aria-expanded={showFacts}
            className="h-7 min-w-0 px-1 type-meta text-foreground/65"
            onPress={() => setShowFacts((v) => !v)}
          >
            {showFacts ? t("pack.factsHide") : t("pack.factsShow")}
          </Button>
        )}
      </div>
      {review.removal ? (
        review.removal.lines.map((line) => (
          <p
            key={line}
            data-removal-line=""
            className="type-caption text-foreground/80"
          >
            {line}
          </p>
        ))
      ) : (
        <Glance review={review} t={t} />
      )}
      {review.removal && review.removal.spaces.length > 1 && (
        <RemovalSpaces spaces={review.removal.spaces} />
      )}
      {review.removal?.undoes && <UndoRemoval proposalId={proposalId} t={t} />}
      <LinkPicture
        links={review.rows.flatMap((r) =>
          r.link
            ? [
                {
                  sourceId: r.subject.id,
                  sourceName: r.subject.name,
                  targetId: r.link.target.id,
                  targetName: r.link.target.name,
                  doubtful: r.link.doubtful,
                  leftOut: r.decision !== "apply",
                },
              ]
            : []
        )}
      />
      {groups.map((group) => (
        <div key={group.action} data-pack-group={group.action}>
          <h3 className="pt-1 type-meta font-medium text-foreground/80">
            {group.heading}
          </h3>
          <ul className="flex flex-col divide-y divide-foreground/[0.05]">
            {group.rows.map((row) => (
              <PackRow
                key={row.ref}
                proposalId={proposalId}
                review={review}
                row={row}
                showFacts={showFacts}
                t={t}
              />
            ))}
          </ul>
        </div>
      ))}
      {hidden > 0 && (
        <Button
          size="sm"
          variant="light"
          className="self-start px-1 type-meta text-foreground/65"
          onPress={() => setShown((n) => n + PACK_ROWS_STEP)}
        >
          {hidden > PACK_ROWS_STEP
            ? t("pack.showMore", {
                step: PACK_ROWS_STEP,
                shown: Math.min(shown, review.rows.length),
                total: review.total,
              })
            : t("pack.showAll", { n: review.total })}
        </Button>
      )}
      {review.unreadable > 0 && (
        <p data-pack-unreadable="" className="type-meta text-status-stale">
          {t("pack.unreadable", { n: review.unreadable })}
        </p>
      )}
    </section>
  );
}
