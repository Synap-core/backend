"use client";

/**
 * A VAULT IMPORT's review steps (decision 99b638b1): the projects its folders
 * become, then the views that list what it made, before its records (the
 * request's own review, unchanged). One step at a time: the step indicator
 * says where the review stands (a step done is a door back), the step's body
 * is a tick list, and ONE filled button moves on ("Next"; on Records the
 * decision bar's Approve).
 *
 * The steps, the rows and their tick state are `vault-steps-model.ts`. A tick
 * is written at once through the pod's per-item doors (`restoreItem` ticks,
 * `rejectItem` unticks) and the request is read again; until it is, the
 * press holds the row. A view whose project is unticked shows unticked and
 * cannot be ticked alone (the approval drops it); ticking the project back
 * brings it back (`vaultItemTicked`). What the pod held back is ONE EXPLAIN
 * line in its step.
 */

import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { Button, Checkbox } from "@heroui/react";
import { Check } from "lucide-react";
import type { PROPOSAL_ITEM_FILED_OFF } from "@synap-core/types/proposals";
import {
  humanizeToken,
  resolveObjectNounPlural,
} from "@synap-core/types/vocabulary";
import type { VaultStructure } from "@synap-core/types/imports";
import { trpc } from "../../../lib/trpc";
import { objectPage } from "../../_lib/object/content/markdown-model";
import { DECISION_VERB } from "../../_lib/request/decision-footer";
import { proposalPageT } from "./copy";
import { itemWriteFailure, type ItemWriteFailure } from "./import-review-model";
import {
  VAULT_ROWS_SHOWN,
  tickDoor,
  vaultProjectRows,
  vaultViewRows,
  withTicks,
  type VaultProjectRow,
  type VaultStepKey,
  type VaultViewRow,
} from "./vault-steps-model";

type T = ReturnType<typeof proposalPageT>;

const ROW =
  "flex min-w-0 flex-col gap-0.5 border-b border-foreground/[0.06] py-2.5 last:border-b-0";
const QUIET = "type-meta text-foreground/65 [overflow-wrap:anywhere]";
const LINK =
  "rounded-sm type-meta text-foreground underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";

/** A step's name: a kind's plural through the vocabulary, Records from the catalog. */
export function vaultStepName(t: T, step: VaultStepKey): string {
  if (step === "projects") return resolveObjectNounPlural("project");
  if (step === "views") return resolveObjectNounPlural("view");
  return t("vault.step.records");
}

/**
 * Where the review stands: every step by name, the current one marked, a
 * step done a door back to it, a step not reached quiet.
 */
export function VaultStepIndicator({
  steps,
  current,
  onStep,
}: {
  steps: readonly VaultStepKey[];
  current: VaultStepKey;
  onStep: (step: VaultStepKey) => void;
}) {
  const t = proposalPageT();
  const at = steps.indexOf(current);
  // A move to another step takes the reader to its top (the bar's button
  // they pressed sits at the bottom); the first draw takes nothing.
  const here = useRef<HTMLSpanElement>(null);
  const drawn = useRef<VaultStepKey | null>(null);
  useEffect(() => {
    if (drawn.current !== null && drawn.current !== current) {
      here.current?.focus();
      here.current?.scrollIntoView?.({ block: "nearest" });
    }
    drawn.current = current;
  }, [current]);
  return (
    <nav aria-label={t("vault.steps")} data-vault-steps={current}>
      <ol className="flex flex-wrap items-center gap-x-1.5 gap-y-1 type-meta">
        {steps.map((step, i) => {
          const name = vaultStepName(t, step);
          return (
            <li key={step} className="flex items-center gap-1.5">
              {i > 0 && (
                <span aria-hidden className="text-foreground/40">
                  ›
                </span>
              )}
              {i < at ? (
                <Button
                  size="sm"
                  variant="light"
                  radius="md"
                  data-vault-step-door={step}
                  className="h-7 min-w-0 gap-1 px-1.5 type-meta text-foreground/75"
                  startContent={<Check aria-hidden size={13} />}
                  onPress={() => onStep(step)}
                >
                  {name}
                </Button>
              ) : i === at ? (
                <span
                  ref={here}
                  tabIndex={-1}
                  aria-current="step"
                  className="flex items-center gap-1.5 rounded-sm font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                >
                  <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-primary/15 px-1 type-label tabular-nums text-primary">
                    {i + 1}
                  </span>
                  {name}
                  <span className="sr-only">
                    {t("vault.stepOf", { n: i + 1, total: steps.length })}
                  </span>
                </span>
              ) : (
                <span className="text-foreground/55">{name}</span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/** The one filled button of a step before Records. */
export function VaultNext({ onNext }: { onNext: () => void }) {
  const t = proposalPageT();
  return (
    <Button
      color="primary"
      radius="md"
      data-verb="vault-next"
      className={DECISION_VERB}
      onPress={onNext}
    >
      {t("vault.next")}
    </Button>
  );
}

/**
 * The person's presses, written through the per-item doors; held on the
 * page until the request is read again (a failed write lets go and says so).
 * `ticks` is the press at once; `answered` only what the pod accepted.
 */
export function useVaultTicks(
  proposalId: string,
  /** What an untick is filed with, when it is not the person's denial. */
  reasonCode?: typeof PROPOSAL_ITEM_FILED_OFF
) {
  const utils = trpc.useUtils();
  // On the mutation, not the call: they still run once the rows unmount (a
  // closed list), so the request is read again whoever is still drawn.
  const reread = {
    // The request is read again: the item's disposition is the pod's.
    onSuccess: () => void utils.proposals.invalidate(),
    // Decided meanwhile: read again, so the page shows the decision.
    onError: (err: unknown) => {
      if (itemWriteFailure(err) === "decided")
        void utils.proposals.invalidate();
    },
  };
  const reject = trpc.proposals.rejectItem.useMutation(reread);
  const restore = trpc.proposals.restoreItem.useMutation(reread);
  const [ticks, setTicks] = useState<Record<string, boolean>>({});
  const [answered, setAnswered] = useState<Record<string, boolean>>({});
  const [failure, setFailure] = useState<ItemWriteFailure | null>(null);
  const [last, setLast] = useState<{ ref: string; ticked: boolean } | null>(
    null
  );
  const set = (ref: string, ticked: boolean) => {
    setFailure(null);
    setLast({ ref, ticked });
    setTicks((prev) => ({ ...prev, [ref]: ticked }));
    const settle = {
      onSuccess: () => setAnswered((prev) => ({ ...prev, [ref]: ticked })),
      onError: (err: unknown) => {
        setTicks((prev) => {
          const { [ref]: _gone, ...rest } = prev;
          return rest;
        });
        setFailure(itemWriteFailure(err));
      },
    };
    const input = { proposalId, itemRef: ref };
    if (tickDoor(ticked) === "restoreItem") restore.mutate(input, settle);
    else reject.mutate(reasonCode ? { ...input, reasonCode } : input, settle);
  };
  /** The last press, once more (after a failure that may be tried again). */
  const retry = () => {
    if (last) set(last.ref, last.ticked);
  };
  const pending = reject.isPending || restore.isPending;
  return {
    ticks,
    answered,
    set,
    retry,
    last,
    failure,
    pending,
  };
}

/** What a refused or failed per-item write says, in the reader's words. */
export function itemFailureWords(t: T, failure: ItemWriteFailure): string {
  if (failure === "decided") return t("item.decided");
  if (failure === "refused") return t("item.refused");
  return t("item.failed");
}

/**
 * The Projects or Views step's body. ONE component for both, so a press on
 * a project still waiting for the pod's answer is read by its view on the
 * next step.
 */
export function VaultStepBody({
  proposalId,
  step,
  structure,
  dispositions,
}: {
  proposalId: string;
  step: "projects" | "views";
  structure: VaultStructure;
  /** The proposal's own `data.dispositions`. */
  dispositions: unknown;
}) {
  const t = proposalPageT();
  const { ticks, set, failure } = useVaultTicks(proposalId);
  const now = withTicks(dispositions, ticks);
  // The order is the one the page opened with: a press never moves a row.
  const [opened] = useState(() => dispositions);
  const withheld =
    step === "projects"
      ? structure.withheld?.projects
      : structure.withheld?.views;
  const projects =
    step === "projects" ? vaultProjectRows(structure, now, opened) : [];
  const views = step === "views" ? vaultViewRows(structure, now, opened) : [];
  const empty = projects.length === 0 && views.length === 0;
  return (
    <section
      aria-label={vaultStepName(t, step)}
      data-vault-step={step}
      className="flex min-w-0 flex-col gap-2"
    >
      {!empty && (
        <p className="type-caption text-foreground/80">
          {t(step === "projects" ? "vault.projects.lead" : "vault.views.lead")}
        </p>
      )}
      {failure && (
        <p role="alert" className="type-meta text-status-down">
          {itemFailureWords(t, failure)}
        </p>
      )}
      {step === "projects" && projects.length > 0 && (
        <CappedRows
          rows={projects}
          render={(row) => (
            <ProjectRow
              key={row.ref}
              row={row}
              t={t}
              onTick={(on) => set(row.ref, on)}
            />
          )}
        />
      )}
      {step === "views" && views.length > 0 && (
        <CappedRows
          rows={views}
          render={(row) => (
            <ViewRow
              key={row.ref}
              row={row}
              t={t}
              onTick={(on) => set(row.ref, on)}
            />
          )}
        />
      )}
      {/* What the pod held back, and why: said once, in its step. */}
      {withheld && (
        <p data-vault-withheld="" className="type-meta text-foreground/70">
          {withheld}
        </p>
      )}
    </section>
  );
}

/** A step's rows, capped, then "Show all N" in place. */
function CappedRows<R extends { ref: string }>({
  rows,
  render,
}: {
  rows: readonly R[];
  render: (row: R) => ReactNode;
}) {
  const t = proposalPageT();
  const [all, setAll] = useState(false);
  const list = useRef<HTMLUListElement>(null);
  // "Show all" leaves with its press: the keyboard goes on to the first row
  // it brought, never back to the page's top.
  useEffect(() => {
    if (!all) return;
    list.current?.children[VAULT_ROWS_SHOWN]?.querySelector<HTMLElement>(
      "input, button, a[href]"
    )?.focus();
  }, [all]);
  const shown = all ? rows : rows.slice(0, VAULT_ROWS_SHOWN);
  return (
    <>
      <ul ref={list} className="flex flex-col">
        {shown.map(render)}
      </ul>
      {rows.length > shown.length && (
        <Button
          size="sm"
          variant="light"
          radius="md"
          data-show-all=""
          className="-ml-3 self-start type-meta text-foreground/70"
          onPress={() => setAll(true)}
        >
          {t("vault.showAll", { n: rows.length })}
        </Button>
      )}
    </>
  );
}

function ProjectRow({
  row,
  t,
  onTick,
}: {
  row: VaultProjectRow;
  t: T;
  onTick: (ticked: boolean) => void;
}) {
  const existing = row.existingProjectId
    ? objectPage("project", row.existingProjectId)
    : null;
  return (
    <li
      className={ROW}
      data-vault-item={row.ref}
      data-vault-ticked={row.ticked ? "on" : "off"}
    >
      <Checkbox
        size="sm"
        isSelected={row.ticked}
        onValueChange={onTick}
        data-item-ref={row.ref}
      >
        <span className="type-caption text-foreground">{row.name}</span>
      </Checkbox>
      <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 pl-7">
        <span className="type-meta text-foreground/75">
          {t(`vault.signal.${row.signal}`)}
        </span>
        <span className={QUIET}>{t("vault.notes", { n: row.notes })}</span>
        <span className={QUIET}>{row.folder}</span>
        {row.existingProjectId &&
          (existing ? (
            <Link href={existing} className={LINK} data-vault-reuses="">
              {t("vault.reuses", { name: row.name })}
            </Link>
          ) : (
            <span className={QUIET}>
              {t("vault.reuses", { name: row.name })}
            </span>
          ))}
      </span>
    </li>
  );
}

function ViewRow({
  row,
  t,
  onTick,
}: {
  row: VaultViewRow;
  t: T;
  onTick: (ticked: boolean) => void;
}) {
  const lists =
    row.lists.by === "kind"
      ? row.lists.kind
        ? t("vault.lists.kind", {
            kind: resolveObjectNounPlural(row.lists.kind),
          })
        : null
      : row.lists.by === "folder"
        ? row.lists.folder
          ? t("vault.lists.folder", { folder: row.lists.folder })
          : null
        : row.lists.project
          ? t("vault.lists.project", { project: row.lists.project })
          : null;
  return (
    <li
      className={ROW}
      data-vault-item={row.ref}
      data-vault-ticked={row.ticked ? "on" : "off"}
    >
      <Checkbox
        size="sm"
        isSelected={row.ticked}
        // Its project is left out: the view goes with it, never alone.
        isDisabled={row.projectLeftOut}
        onValueChange={onTick}
        data-item-ref={row.ref}
      >
        <span className="type-caption text-foreground">{row.name}</span>
      </Checkbox>
      <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 pl-7">
        <span className="type-meta text-foreground/75">
          {humanizeToken(row.viewType)}
        </span>
        {lists && <span className={QUIET}>{lists}</span>}
        <span className={QUIET}>{t("vault.records", { n: row.records })}</span>
      </span>
      {row.projectLeftOut && (
        <span data-vault-project-left-out="" className={`${QUIET} pl-7`}>
          {t("vault.projectLeftOut")}
        </span>
      )}
    </li>
  );
}
