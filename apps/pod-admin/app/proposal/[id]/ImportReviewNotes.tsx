"use client";

/**
 * Quiet lines of an import's review, each one rung from the default view:
 * its header (what it adds, a door to what it left out, what to check behind
 * a disclosure), the passages it left out (one line, the list behind it) and, on a card the
 * import changed, why it changed it (one disclosure).
 */
import { useEffect, useRef, useState } from "react";
import { Accordion, AccordionItem, Button } from "@heroui/react";
import { Check, ShieldAlert } from "lucide-react";
import type { ImportChange } from "@synap-core/types/imports";
import { PROPOSAL_ITEM_FILED_OFF } from "@synap-core/types/proposals";
import {
  resolveObjectNoun,
  resolveObjectNounPlural,
} from "@synap-core/types/vocabulary";
import { DISCLOSURE_INDICATOR_PROPS } from "../../_lib/object/disclosure";
import { proposalPageT } from "./copy";
import {
  importFindingWords,
  type ImportFinding,
  type ImportLeftOutItem,
  type ImportQualityView,
  type readImportLeftOut,
} from "./import-review-model";
import { itemFailureWords, useVaultTicks } from "./VaultSteps";

type T = ReturnType<typeof proposalPageT>;

/**
 * A finding in the reader's words: the catalog's sentence for the pod's id,
 * or the pod's own sentence for an id the catalog does not know yet.
 */
function findingSentence(t: T, f: ImportFinding): string {
  const words = importFindingWords(f);
  if (!words) return f.message;
  // The key is one of the catalog's (pinned by import-review-model.test.ts),
  // counted or not as `n` says.
  const say = t as unknown as (key: string, params?: { n: number }) => string;
  return words.n === null ? say(words.key) : say(words.key, { n: words.n });
}

const BLOCKER_ICON = "inline h-3.5 w-3.5 align-[-2px] text-status-down";

const TRIGGER = {
  ...DISCLOSURE_INDICATOR_PROPS.classNames,
  trigger: "py-1",
  content: "pt-0 pb-2",
};

/**
 * The top of an import's review: what approving adds, by kind, then a door to
 * what it left out, then what to check (the findings open on demand). The
 * pod's score and summary sentence are not said.
 */
export function ImportReviewHeader({
  quality,
  additions,
  leftOutCount,
  onShowLeftOut,
}: {
  quality: ImportQualityView;
  /** Empty once nothing is to be added (decided, or not decided here). */
  additions: readonly { kind: string | null; n: number }[];
  leftOutCount: number;
  onShowLeftOut: () => void;
}) {
  const t = proposalPageT();
  const list = additions
    .map(({ kind, n }) => {
      const noun = (n === 1 ? resolveObjectNoun : resolveObjectNounPlural)(
        kind ?? "record"
      );
      return `${n} ${noun.toLowerCase()}`;
    })
    .join(" · ");
  const { findings } = quality;
  const blocked = findings.some((f) => f.severity === "blocker");
  const check = t("import.quality.check", { n: findings.length });
  return (
    <div data-import-header="" className="flex min-w-0 flex-col items-start">
      {list && (
        <p data-import-adds="" className="type-caption text-foreground">
          {t("import.adds", { list })}
        </p>
      )}
      {leftOutCount > 0 && (
        <Button
          size="sm"
          variant="light"
          radius="md"
          data-import-left-out-door=""
          className="-ml-3 type-meta text-foreground underline decoration-foreground/30 underline-offset-2"
          onPress={onShowLeftOut}
        >
          {t("import.leftOut.count", { n: leftOutCount })}
        </Button>
      )}
      {findings.length > 0 && (
        <div data-import-quality="" className="w-full">
          <Accordion className="px-0" variant="light">
            <AccordionItem
              key="quality"
              aria-label={
                blocked ? `${t("import.quality.blocker")} · ${check}` : check
              }
              {...DISCLOSURE_INDICATOR_PROPS}
              classNames={TRIGGER}
              title={
                <span className="type-meta text-foreground/70">
                  {blocked && (
                    <ShieldAlert
                      data-import-blocker=""
                      aria-label={t("import.quality.blocker")}
                      className={`mr-1.5 ${BLOCKER_ICON}`}
                    />
                  )}
                  {check}
                </span>
              }
            >
              <ul
                data-import-findings=""
                className="flex flex-col gap-1 type-meta text-foreground/75"
              >
                {findings.map((f) => (
                  <li key={f.id} data-finding={f.id}>
                    {f.severity === "blocker" && (
                      <ShieldAlert
                        data-import-blocker=""
                        aria-label={t("import.quality.blocker")}
                        className={`mr-1.5 ${BLOCKER_ICON}`}
                      />
                    )}
                    {findingSentence(t, f)}
                  </li>
                ))}
              </ul>
            </AccordionItem>
          </Accordion>
        </div>
      )}
    </div>
  );
}

/** Left-out passages drawn before "Show all N". */
export const LEFT_OUT_SHOWN = 8;

function LeftOutHead({ item }: { item: ImportLeftOutItem }) {
  return (
    <span className="flex min-w-0 flex-col break-words">
      <span className="type-caption text-foreground/85">{item.title}</span>
      {item.reason && (
        <span className="type-meta text-foreground/70">{item.reason}</span>
      )}
      <span className="type-meta text-foreground/55">{item.file}</span>
    </span>
  );
}

/** One left-out passage; its text opens on demand. */
function LeftOutRow({ item }: { item: ImportLeftOutItem }) {
  if (item.text === null) return <LeftOutHead item={item} />;
  return (
    <Accordion className="px-0" variant="light">
      <AccordionItem
        key="passage"
        aria-label={item.title}
        {...DISCLOSURE_INDICATOR_PROPS}
        classNames={TRIGGER}
        title={<LeftOutHead item={item} />}
      >
        <p className="whitespace-pre-wrap break-words type-meta text-foreground/75">
          {item.text}
        </p>
      </AccordionItem>
    </Accordion>
  );
}

/**
 * A left-out passage's one act: "Make a record" takes its item back
 * (`restoreItem`); once the pod took it, it says so and may be left out
 * again. While the pod answers, the row keeps what it was and says what is
 * under way; nothing reads "Will be added" before the pod agreed.
 */
function MakeRecord({
  proposalId,
  itemRef,
  dropped,
}: {
  proposalId: string;
  itemRef: string;
  /** The pod's disposition: the item is still left out. */
  dropped: boolean;
}) {
  const t = proposalPageT();
  const { answered, set, retry, last, failure, pending } = useVaultTicks(
    proposalId,
    PROPOSAL_ITEM_FILED_OFF
  );
  const taken = answered[itemRef] ?? !dropped;
  const adding = last?.ticked ?? !taken;
  // Try again leaves with its press: the keyboard stays on the row's act.
  const act = useRef<HTMLButtonElement>(null);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span
        role="status"
        data-left-out-status=""
        // Mounted empty, so what it says next is announced; no gap while empty.
        className="flex items-center gap-1 type-meta text-foreground/75 empty:-mr-2"
      >
        {pending ? (
          adding ? (
            t("import.leftOut.adding")
          ) : (
            t("import.leftOut.leaving")
          )
        ) : taken ? (
          <span data-left-out-taken="" className="flex items-center gap-1">
            <Check className="h-3.5 w-3.5" aria-hidden />
            {t("import.leftOut.added")}
          </span>
        ) : null}
      </span>
      <Button
        size="sm"
        variant="light"
        radius="md"
        ref={act}
        data-verb={taken ? "leave-out" : "make-record"}
        data-item-ref={itemRef}
        className="h-7 min-w-0 px-2 type-meta"
        // Busy is said, never `isLoading` (it drops the keyboard's focus).
        aria-busy={pending || undefined}
        onPress={() => {
          if (!pending) set(itemRef, !taken);
        }}
      >
        {taken ? t("item.leaveOut") : t("import.leftOut.make")}
      </Button>
      {failure && !pending && (
        <span
          role="alert"
          data-left-out-failure={failure}
          className="flex flex-wrap items-center gap-1 type-meta text-status-down"
        >
          {failure !== "failed"
            ? itemFailureWords(t, failure)
            : adding
              ? t("import.leftOut.failedAdd")
              : t("import.leftOut.failedLeave")}
          {/* A refusal would be refused again: no second try is offered. */}
          {failure === "failed" && (
            <Button
              size="sm"
              variant="light"
              radius="md"
              data-verb="retry"
              className="h-7 min-w-0 px-2 type-meta"
              onPress={() => {
                act.current?.focus();
                retry();
              }}
            >
              {t("item.retry")}
            </Button>
          )}
        </span>
      )}
    </div>
  );
}

/** The passages the import left out: one closed line, the list behind it. */
export function ImportLeftOut({
  leftOut,
  open,
  onOpenChange,
  reveal,
  onRevealed,
  count,
  decide,
}: {
  leftOut: NonNullable<ReturnType<typeof readImportLeftOut>>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The header's door was pressed: bring the list to the reader, once. */
  reveal: boolean;
  onRevealed: () => void;
  /** How many are still left out (`importLeftOutCount`). */
  count: number;
  /** While the reader decides: what is still left out. Null otherwise. */
  decide: { proposalId: string; dropped: ReadonlySet<string> } | null;
}) {
  const [all, setAll] = useState(false);
  const here = useRef<HTMLDivElement>(null);
  const firstMore = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (!reveal) return;
    here.current?.querySelector("button")?.focus();
    here.current?.scrollIntoView?.({ block: "start" });
    onRevealed();
  }, [reveal, onRevealed]);
  // "Show all" leaves with its press: the keyboard goes on to the first
  // passage it brought, never back to the page's top.
  useEffect(() => {
    if (!all) return;
    const row = firstMore.current;
    (row?.querySelector<HTMLElement>("button, a[href]") ?? row)?.focus();
  }, [all]);
  const t = proposalPageT();
  const title = t("import.leftOut.count", { n: count });
  const shown = all ? leftOut.items : leftOut.items.slice(0, LEFT_OUT_SHOWN);
  return (
    <div data-import-left-out="" ref={here}>
      <Accordion
        className="px-0"
        variant="light"
        selectedKeys={open ? ["leftOut"] : []}
        onSelectionChange={(keys) =>
          onOpenChange(keys === "all" || keys.has("leftOut"))
        }
      >
        <AccordionItem
          key="leftOut"
          aria-label={title}
          {...DISCLOSURE_INDICATOR_PROPS}
          classNames={TRIGGER}
          title={<span className="type-meta text-foreground/70">{title}</span>}
        >
          <ul className="flex flex-col divide-y divide-foreground/[0.05]">
            {shown.map((item, i) => (
              <li
                key={item.ref ?? `${i}:${item.file}:${item.title}`}
                ref={i === LEFT_OUT_SHOWN ? firstMore : undefined}
                tabIndex={i === LEFT_OUT_SHOWN ? -1 : undefined}
                className="rounded-sm py-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
              >
                <LeftOutRow item={item} />
                {decide && item.ref && (
                  <MakeRecord
                    proposalId={decide.proposalId}
                    itemRef={item.ref}
                    dropped={decide.dropped.has(item.ref)}
                  />
                )}
              </li>
            ))}
          </ul>
          {leftOut.items.length > shown.length && (
            <Button
              size="sm"
              variant="light"
              data-show-all=""
              className="px-1 type-meta text-foreground/65"
              onPress={() => setAll(true)}
            >
              {t("import.leftOut.showAll", { n: leftOut.items.length })}
            </Button>
          )}
        </AccordionItem>
      </Accordion>
    </div>
  );
}

/** One card's "why the import changed this", closed until asked. */
export function ChangedByNote({
  changes,
}: {
  changes: readonly ImportChange[];
}) {
  const t = proposalPageT();
  if (changes.length === 0) return null;
  return (
    <div data-import-changed-by="">
      <Accordion className="px-0" variant="light">
        <AccordionItem
          key="changed"
          aria-label={t("import.changedBy")}
          {...DISCLOSURE_INDICATOR_PROPS}
          classNames={TRIGGER}
          title={
            <span className="type-meta text-foreground/60">
              {t("import.changedBy")}
            </span>
          }
        >
          <ul className="flex flex-col gap-1 type-meta text-foreground/75">
            {changes.map((c) => (
              <li key={c.rule} data-change-rule={c.rule}>
                {c.why}
              </li>
            ))}
          </ul>
        </AccordionItem>
      </Accordion>
    </div>
  );
}
