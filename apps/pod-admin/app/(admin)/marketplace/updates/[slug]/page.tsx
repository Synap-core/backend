"use client";

/**
 * Review one template update, in the guided install's frame (design b6e873ea
 * §6, slice S1, on today's update data): the step rail beside one main column,
 * ONE step at a time. What's new (the versions and what each state counts) →
 * Review the update (one card per changed field, the records it would touch,
 * what applying does, and ONE named primary in a decision bar pinned to the
 * window: "Update skill", with "Not now" and "Stop updates") → Updated (a
 * receipt with Undo and the next update in the queue).
 *
 * Every state is said, never guessed: loading (the page's shape), a failed
 * read (Try again; never "no update"), gone (no update waits for this
 * package), the catalog moved while the page was open (409: nothing written,
 * Reload), and an apply that became a request (an agent, or a person without
 * the right) with its door.
 *
 * The plan is the pod's (`packageUpdates.get`, one comparator); the choices,
 * the recommendation and the bar's words are the model's (`updates-model.ts`).
 */

import { Button } from "@heroui/react";
import { ChevronLeft, ChevronRight, CircleAlert } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import {
  Fragment,
  Suspense,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { TFunction } from "@synap-core/types/i18n";
import { redirectToLoginIfUnauthorized } from "../../../../../lib/auth-redirect";
import { navHref } from "../../../../../lib/console-nav";
import { navWord } from "../../../components/copy";
import {
  useConsoleLocale,
  useT,
} from "../../../../../lib/i18n/locale-provider";
import { Breadcrumbs } from "../../../../_lib/object/object-header";
import {
  openedSkillOf,
  SkillOpened,
} from "../../../../_lib/knowhow/skill-opened";
import { ObjectPage } from "../../../../_lib/object/object-page";
import { ConfirmModal } from "../../../components/confirm-modal";
import {
  PageFallback,
  PageShell,
  PageSkeleton,
} from "../../../components/page-header";
import { ResourceRowError } from "../../../components/resource-row";
import { catalogDetailHref, catalogKindLabel } from "../../_lib/catalog-model";
import { en as installEn, fr as installFr } from "../../_lib/install-copy";
import { updateSteps, type UpdateStepKey } from "../../_lib/install-flow-model";
import { StepPosition, StepRail } from "../../_lib/step-rail";
import {
  choiceKey,
  type PackageUpdatePlan,
  packageFieldLabel,
  type PackageUpdateApplyResult,
  type PackageUpdateSummary,
} from "../_lib/contract";
import { GuidesLeftOff } from "../../_lib/guides-left-off";
import { ChoiceBoxes } from "../_lib/choice-boxes";
import { en, fr } from "../_lib/copy";
import { UpdateNotes } from "../_lib/update-notes";
import { DataChangePreviewBlock } from "../_lib/data-change-preview";
import { FieldCard } from "../_lib/field-card";
import { OFFICIAL_SOURCE_ID } from "@synap-core/types/marketplace-source";
import type { SetupAccount } from "@synap-core/types/package-updates";
import { UpdateMark } from "../_lib/update-mark";
import { packageUpdateHref } from "../_lib/updates-tab";
import {
  actionChangeWords,
  stateCountLabel,
  summaryMark,
} from "../_lib/update-words";
import {
  applyInput,
  applyRefusalOf,
  type ChoiceId,
  type Decision,
  decisionOf,
  fieldMark,
  groupMark,
  afterYesOf,
  type AfterYes,
  stillAsks,
  hasNews,
  editsOf,
  initialAccepted,
  initialChoices,
  isWholePackage,
  nextAfter,
  nothingButSetup,
  onlyWaitsForSetup,
  setupIsThere,
  setupLeft,
  spacesToShow,
  queuePosition,
  readableVersion,
  recommendedChoice,
  stateCounts,
  ticksAfterReload,
  updateFailureOf,
} from "../_lib/updates-model";
import {
  useApplyPackageUpdate,
  useDetachPackage,
  usePackageUpdateList,
  useNotNow,
  useSkipUpdate,
  usePackageUpdatePlan,
  useUndoPackageUpdate,
  useUpdateHolds,
} from "../_lib/use-package-updates";

const CATALOGS = { en, fr };
/** The frame's words (the rail and the step names) are the guided install's. */
const FRAME_CATALOGS = { en: installEn, fr: installFr };

/** The Updates tab, where "Not now" and "Back to updates" go. */
const UPDATES_HREF = navHref("marketplace", { tab: "updates" });

/**
 * The page is one space's when its route names it (`/workspaces/<id>/updates/
 * <slug>`): its owner reads and accepts it in that space alone, and leaves
 * for the space, not for the pod's list of updates.
 */
function useSpace() {
  const { id } = useParams<{ id?: string }>() ?? {};
  return id
    ? { space: id, backHref: `/open/workspace/${encodeURIComponent(id)}` }
    : { space: undefined, backHref: UPDATES_HREF };
}

function useCrumbs(last?: string) {
  const t = useT(CATALOGS);
  const { space, backHref } = useSpace();
  return [
    space
      ? { label: navWord("spaces"), href: navHref("spaces") }
      : { label: navWord("marketplace"), href: navHref("marketplace") },
    {
      label: space ? t("review.trail.space") : t("review.trail"),
      href: backHref,
    },
    ...(last ? [{ label: last }] : []),
  ];
}

function decodeSegment(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export default function PackageUpdatePage() {
  return (
    <Suspense fallback={<PageFallback />}>
      <PackageUpdate />
    </Suspense>
  );
}

function PackageUpdate() {
  const t = useT(CATALOGS);
  const params = useParams<{ slug: string }>();
  const slug = decodeSegment(params?.slug ?? "");
  const { space, backHref } = useSpace();
  const crumbs = useCrumbs();
  const plan = usePackageUpdatePlan(slug, { space });
  // The pod's list and its queue are an admin's.
  const list = usePackageUpdateList({ enabled: !space });
  const [reloads, setReloads] = useState(0);

  async function onReload() {
    const read = await plan.refetch();
    if (!read.isError) setReloads((n) => n + 1);
    return read;
  }

  useEffect(() => {
    if (plan.error) redirectToLoginIfUnauthorized(plan.error);
  }, [plan.error]);

  // Once read, the plan stays on screen: after an apply the pod no longer has
  // an update for it, and the receipt must not turn into "no update".
  if (plan.data) {
    return (
      <ReviewUpdate
        // A new catalog version is a new review: choices start again.
        key={`${plan.data.slug}@${plan.data.latestVersion ?? ""}`}
        plan={plan.data}
        list={list.data?.updates ?? null}
        read={{ error: plan.error, dataUpdatedAt: plan.dataUpdatedAt }}
        reloads={reloads}
        onReload={onReload}
      />
    );
  }
  if (plan.isLoading) {
    return (
      <PageShell>
        <PageSkeleton rows={5} label={t("review.loading")} />
      </PageShell>
    );
  }
  return (
    <PageShell className="flex flex-col gap-4">
      <Breadcrumbs crumbs={crumbs} />
      {updateFailureOf(plan.error) === "gone" ? (
        <div className="flex flex-col items-start gap-2 rounded-lg bg-foreground/[0.02] p-4 ring-1 ring-inset ring-foreground/10">
          <p className="text-[13px] font-medium text-foreground">
            {t("review.gone.title")}
          </p>
          <p className="text-[12.5px] text-foreground/65">
            {t("review.gone.body")}
          </p>
          <Link
            href={backHref}
            className="rounded-sm text-[12.5px] text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
          >
            {space ? t("receipt.space") : t("review.gone.back")}
          </Link>
        </div>
      ) : (
        <ResourceRowError
          message={t("review.failed")}
          onRetry={() => void plan.refetch()}
        />
      )}
    </PageShell>
  );
}

type Outcome =
  | { kind: "editing" }
  | { kind: "stale"; why: string | null }
  | { kind: "failed"; why?: string | null }
  | {
      kind: "receipt";
      result: PackageUpdateApplyResult;
      changedNothing: boolean;
      /** When the page they answered was read: a later read says what is left. */
      answeredAt: number;
      /** The skills they ticked to open to every space. */
      opened: string[];
    }
  | { kind: "stopped" };

function ReviewUpdate({
  plan,
  list,
  read,
  reloads,
  onReload,
}: {
  plan: PackageUpdatePlan;
  list: readonly PackageUpdateSummary[] | null;
  /** How the last read of `plan` went. */
  read: { error: unknown; dataUpdatedAt: number };
  /** How often "Reload" read it again. */
  reloads: number;
  onReload: () => Promise<{ isError: boolean }>;
}) {
  const t = useT(CATALOGS);
  const tf = useT(FRAME_CATALOGS);
  const { space, backHref } = useSpace();
  const breadcrumb = useCrumbs(plan.name);
  const { holds } = useUpdateHolds();
  const [chosen, setChosen] = useState<Record<string, ChoiceId>>(() =>
    initialChoices(plan)
  );
  const [edits, setEdits] = useState<Record<string, string>>({});
  // What the person ticked, by id: changes to records (`acceptDataChanges`)
  // and to what a space already holds (`acceptItems`).
  const [accepted, setAccepted] = useState<ReadonlySet<string>>(() =>
    initialAccepted(plan)
  );
  // The folds they opened: what is in one was on the page.
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(new Set());
  const onUnfold = (ids: string[]) =>
    setUnfolded((prev) => new Set([...prev, ...ids]));
  // Read again at the same version: what they ticked stays.
  const [drawn, setDrawn] = useState(plan);
  if (drawn !== plan) {
    setDrawn(plan);
    setAccepted((prev) => ticksAfterReload(prev, drawn, plan));
  }
  const [outcome, setOutcome] = useState<Outcome>({ kind: "editing" });
  const [step, setStep] = useState<Exclude<UpdateStepKey, "updated">>(
    hasNews(plan) ? "news" : "reviewUpdate"
  );
  const [stopping, setStopping] = useState(false);
  // "Reload" goes once pressed, and a new version draws the page again: the
  // keyboard goes on at the step's heading.
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (reloads > 0) heading.current?.focus();
  }, [reloads]);
  const apply = useApplyPackageUpdate(space);
  const detach = useDetachPackage();

  const decision = decisionOf(plan, chosen, edits, accepted);
  const { group, label: markLabel } = summaryMark(t, plan, holds);
  const queue = list ? queuePosition(list, plan.slug, holds) : null;
  const kindWord = catalogKindLabel(plan.kind);
  const busy = apply.isPending || detach.isPending;

  async function onApply() {
    try {
      const result = await apply.mutateAsync(
        applyInput(plan, chosen, edits, accepted, unfolded)
      );
      setOutcome({
        kind: "receipt",
        result,
        changedNothing: decision.primary === "keep",
        answeredAt: read.dataUpdatedAt,
        opened: [...accepted].flatMap((id) => openedSkillOf(id) ?? []),
      });
      window.scrollTo({ top: 0 });
    } catch (err) {
      const refusal = applyRefusalOf(err);
      setOutcome(refusal);
      // Said at the top of the page, above the boxes.
      if (refusal.kind === "stale") window.scrollTo({ top: 0 });
    }
  }

  async function onReloadHere() {
    const read = await onReload();
    if (!read.isError) setOutcome({ kind: "editing" });
  }

  async function onStop() {
    try {
      await detach.mutateAsync(plan.rows);
      setStopping(false);
      setOutcome({ kind: "stopped" });
    } catch {
      setStopping(false);
      setOutcome({ kind: "failed" });
    }
  }

  const finished = outcome.kind === "receipt" || outcome.kind === "stopped";
  const waits = onlyWaitsForSetup(plan);
  // What waits for a pod admin keeps the update open after the owner's yes.
  const partly = (plan.forAdmin?.length ?? 0) > 0 && !plan.answered?.admin;
  const ownerDone = plan.answered?.owner === "yes";
  // Its fields say it for a package compared by field; nothing else to read.
  const afterYes =
    outcome.kind === "receipt" &&
    outcome.result.status === "applied" &&
    isWholePackage(plan)
      ? afterYesOf(outcome.answeredAt, read)
      : "done";
  const header = {
    kind: plan.kind,
    noun: (
      <span className="flex flex-wrap items-center gap-2">
        {ownerDone ? (
          <UpdateMark mark={groupMark("approval")} label={t("mark.partly")} />
        ) : outcome.kind === "receipt" &&
          outcome.result.status === "applied" &&
          afterYes === "done" ? (
          <UpdateMark mark={groupMark("current")} label={t("mark.current")} />
        ) : waits ? (
          setupIsThere(plan) ? (
            <UpdateMark
              mark={groupMark("review")}
              label={t("setup.readyMark")}
            />
          ) : (
            <UpdateMark mark={groupMark("approval")} label={t("setup.mark")} />
          )
        ) : plan.unfinished ? (
          <UpdateMark mark={groupMark("consent")} label={t("stopped.mark")} />
        ) : (
          <UpdateMark mark={groupMark(group)} label={markLabel} />
        )}
        <span>{kindWord}</span>
      </span>
    ),
    title: plan.name,
    summary: finished
      ? null
      : ownerDone
        ? t(
            plan.forAdmin?.length && !plan.answered?.admin
              ? "yourPart.done"
              : "yourPart.finishing"
          )
        : reviewSummary(t, group, kindWord, plan),
    breadcrumb,
    primaryAction: queue && <Queue queue={queue} />,
  };

  const from = readableVersion(plan.installedVersion);
  const to = readableVersion(plan.latestVersion);
  const versions = from && to ? { from, to } : null;
  const at: UpdateStepKey = finished || ownerDone ? "updated" : step;
  const steps = updateSteps(tf, {
    at,
    from: versions?.from ?? null,
    to: versions?.to ?? null,
    news: hasNews(plan),
  });
  const STEP_LABEL = {
    news: tf("step.news"),
    reviewUpdate: waits ? t("setup.heading") : tf("step.reviewUpdate"),
    updated: waits ? t("setup.done") : tf("step.updated"),
  } satisfies Record<UpdateStepKey, string>;
  const position = steps.findIndex((s) => s.state === "current");

  /** The frame: header, the rail, and the one step the column shows. */
  const frame = (body: ReactNode) => (
    <PageShell width="wide" className="flex flex-col gap-5">
      <ObjectPage
        header={header}
        railLabel={tf("rail.label")}
        rail={
          <StepRail
            steps={steps.map((s) => ({ ...s, label: STEP_LABEL[s.key] }))}
            words={{
              title: waits
                ? t("setup.rail", { name: plan.name })
                : tf("rail.updating", { name: plan.name }),
              change: tf("rail.change"),
              done: tf("rail.done"),
              attention: tf("rail.attention"),
              reassure:
                finished || ownerDone ? null : tf("rail.reassure.update"),
            }}
          />
        }
      >
        <section
          aria-labelledby="update-step"
          className="flex flex-col gap-5"
          data-update-step={at}
        >
          <StepPosition
            text={tf("rail.position", {
              n: position + 1,
              total: steps.length,
              label: STEP_LABEL[at],
            })}
          />
          <h2
            id="update-step"
            ref={heading}
            tabIndex={-1}
            className="text-[16px] font-medium tracking-tight text-foreground focus:outline-none"
          >
            {STEP_LABEL[at]}
          </h2>
          {body}
        </section>
      </ObjectPage>
    </PageShell>
  );

  if (outcome.kind === "receipt" || outcome.kind === "stopped") {
    return frame(
      <Receipt
        plan={plan}
        outcome={outcome}
        afterYes={afterYes}
        onNewChoices={
          afterYes === "open" && !ownerDone && stillAsks(plan)
            ? () => setOutcome({ kind: "editing" })
            : undefined
        }
        next={list ? nextAfter(list, plan.slug, holds) : null}
      />
    );
  }

  const sameRest = plan.rows.reduce(
    (n, row) => n + row.fields.filter((f) => f.state === "same").length,
    0
  );
  const severalParts = plan.rows.length > 1;

  const conflict = outcome.kind === "stale" && (
    <Notice tone="warning">
      <p className="min-w-0 flex-1 text-foreground">
        {outcome.why ?? t("review.conflict")}
      </p>
      <Button
        size="sm"
        variant="flat"
        radius="md"
        onPress={() => void onReloadHere()}
      >
        {t("review.conflict.reload")}
      </Button>
    </Notice>
  );

  if (step === "news") {
    // What's new: the versions and what each state counts; the fields
    // themselves, and their choices, are the next step.
    return frame(
      <>
        {conflict}
        {(stateCounts(plan.counts).length > 0 || versions) && (
          <section className="flex flex-wrap items-center gap-2 rounded-lg bg-foreground/[0.02] px-4 py-3 ring-1 ring-inset ring-foreground/10">
            {stateCounts(plan.counts).map(({ state, count }) => (
              <UpdateMark
                key={state}
                mark={fieldMark(state)}
                label={stateCountLabel(t, state, count)}
              />
            ))}
            {versions && (
              <span className="text-[12px] text-foreground/65 sm:ml-auto">
                {t("review.version")}{" "}
                <span className="font-mono">
                  {versions.from} → {versions.to}
                </span>
              </span>
            )}
          </section>
        )}
        {/* The catalog's own notes on what this version brings. */}
        <UpdateNotes notes={plan.notes} />
        {sameRest > 0 && (
          <p className="text-[12.5px] text-foreground/65">
            {t("review.sameRest", { n: sameRest })}
          </p>
        )}
        {plan.actions && <ActionChanges t={t} actions={plan.actions} brief />}
        <Button
          size="sm"
          radius="md"
          color="primary"
          className="w-fit"
          onPress={() => {
            setStep("reviewUpdate");
            window.scrollTo({ top: 0 });
          }}
        >
          {tf("where.continue")}
        </Button>
      </>
    );
  }

  const tick = (id: string, on: boolean) =>
    setAccepted((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  // Its owner's page: what reaches other spaces is not theirs to accept.
  const forAdmin =
    plan.forAdmin && plan.forAdmin.length > 0 ? (
      <section className="flex flex-col gap-2" data-for-admin>
        <h3 className="type-row-title font-medium tracking-tight text-foreground">
          {t("forAdmin.title")}
        </h3>
        <div className="flex flex-col gap-2 rounded-lg bg-foreground/[0.02] p-4 ring-1 ring-inset ring-foreground/10">
          <ul className="flex flex-col gap-1 type-caption text-foreground">
            {plan.forAdmin.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          <p className="type-meta text-foreground/65">
            {t(
              plan.answered?.admin === "yes"
                ? "forAdmin.agreed"
                : plan.answered?.admin === "no"
                  ? "forAdmin.leftOut"
                  : "forAdmin.note"
            )}
          </p>
        </div>
      </section>
    ) : null;

  // They answered, now or on an earlier visit: only an admin's half is left.
  if (ownerDone)
    return frame(
      <>
        {forAdmin}
        <Button
          as={Link}
          href={backHref}
          size="sm"
          variant="flat"
          radius="md"
          className="w-fit"
        >
          {t("receipt.space")}
        </Button>
      </>
    );

  return frame(
    <>
      {conflict}
      {plan.unfinished && outcome.kind === "editing" && (
        <Notice tone="warning">
          <p className="min-w-0 flex-1 text-foreground">{plan.unfinished}</p>
        </Notice>
      )}

      {plan.waitsForSetup && outcome.kind === "editing" && (
        <Notice tone="warning">
          <p className="min-w-0 flex-1 text-foreground">
            <SetupNeeds t={t} plan={plan} />
          </p>
        </Notice>
      )}

      {/* A capability's update, said as actions, and what it can break. */}
      {plan.actions && <ActionChanges t={t} actions={plan.actions} />}
      <ChoiceBoxes
        title={t("space.choices")}
        reaches={t("space.reaches")}
        foldTitle={(n) => t("space.saidNo", { n })}
        onUnfold={onUnfold}
        choices={plan.choices}
        ticked={accepted}
        disabled={busy}
        onTick={tick}
      />

      {/* A space's update: what it adds, renames and keeps, before it runs. */}
      {spacesToShow(plan).map((space) => (
        <SpaceChanges
          key={space.workspaceId}
          t={t}
          space={space}
          ticked={accepted}
          disabled={busy}
          onTick={tick}
          onUnfold={onUnfold}
        />
      ))}

      {forAdmin}

      {!!plan.waitingForOthers && (
        <p className="type-meta text-foreground/65">
          {t("list.others", { n: plan.waitingForOthers })}
        </p>
      )}

      {/* The change: each changed field, with its choice. */}
      {plan.rows.map((row) => {
        const changed = row.fields.filter((f) => f.state !== "same");
        // A part with nothing changed says nothing (OMIT): What's new
        // counted it in its "same" line.
        if (changed.length === 0) return null;
        const refused = changed.filter((f) => f.saidNo);
        const card = (field: (typeof changed)[number]) => {
          const key = choiceKey(row.rowId, field.key);
          return (
            <FieldCard
              key={key}
              field={field}
              recommended={recommendedChoice(field, plan.recommended?.[key])}
              choice={chosen[key]}
              edited={edits[key]}
              disabled={busy}
              onChoose={(c) => setChosen((prev) => ({ ...prev, [key]: c }))}
              onEdit={(text) => setEdits((prev) => ({ ...prev, [key]: text }))}
            />
          );
        };
        return (
          <section key={row.rowId} className="flex flex-col gap-3">
            {severalParts && (
              <h3 className="text-[14px] font-medium tracking-tight text-foreground">
                {row.name}{" "}
                <span className="font-normal text-foreground/60">
                  · {catalogKindLabel(row.rowKind)}
                </span>
              </h3>
            )}
            {changed.filter((f) => !f.saidNo).map(card)}
            {refused.length > 0 && (
              <details>
                <summary className="w-fit cursor-pointer rounded-sm type-meta text-foreground/75 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40">
                  {t("space.saidNo", { n: refused.length })}
                </summary>
                <div className="flex flex-col gap-3 pt-2">
                  {refused.map(card)}
                </div>
              </details>
            )}
          </section>
        );
      })}

      {(plan.dataChanges?.count ?? 0) > 0 && plan.dataChanges && (
        <section className="flex flex-col gap-2">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="text-[14px] font-medium tracking-tight text-foreground">
              {t("records.title")}
            </h3>
            <span className="text-[12px] text-foreground/65">
              {t("records.meta")}
            </span>
          </div>
          <div className="flex flex-col gap-2 rounded-lg bg-foreground/[0.02] p-4 ring-1 ring-inset ring-foreground/10">
            <ul className="flex flex-col gap-2.5">
              {plan.dataChanges.items.map((change) => (
                <li key={change.id} className="text-[13px] text-foreground">
                  {change.preview ? (
                    // Before → after, drawn (finding 4e4b2858).
                    <DataChangePreviewBlock
                      preview={change.preview}
                      control={
                        change.destructive
                          ? undefined
                          : (titleId) => (
                              <input
                                type="checkbox"
                                className="mt-1"
                                aria-labelledby={titleId}
                                checked={accepted.has(change.id)}
                                disabled={busy}
                                onChange={(e) =>
                                  setAccepted((prev) => {
                                    const next = new Set(prev);
                                    if (e.target.checked) next.add(change.id);
                                    else next.delete(change.id);
                                    return next;
                                  })
                                }
                              />
                            )
                      }
                      footer={
                        change.destructive ? (
                          <span className="text-[12px] text-status-stale">
                            {t("records.destructive")}
                          </span>
                        ) : undefined
                      }
                    />
                  ) : change.destructive ? (
                    // Never run by an update: shown, with no box.
                    <span className="flex flex-col">
                      <span>{change.sentence}</span>
                      <span className="text-[12px] text-status-stale">
                        {t("records.destructive")}
                      </span>
                    </span>
                  ) : (
                    <label className="flex items-start gap-2">
                      <input
                        type="checkbox"
                        className="mt-1"
                        checked={accepted.has(change.id)}
                        disabled={busy}
                        onChange={(e) =>
                          setAccepted((prev) => {
                            const next = new Set(prev);
                            if (e.target.checked) next.add(change.id);
                            else next.delete(change.id);
                            return next;
                          })
                        }
                      />
                      <span className="flex flex-col">
                        <span className="whitespace-pre-line">
                          {change.sentence}
                        </span>
                        {change.affected !== null && (
                          <span className="text-[12px] text-foreground/65">
                            {t("records.affected", { n: change.affected })}
                          </span>
                        )}
                      </span>
                    </label>
                  )}
                </li>
              ))}
            </ul>
            <p className="text-[12px] text-foreground/65">
              {t("records.note")}
            </p>
          </div>
        </section>
      )}

      {/* For the curious: the bar already says what applying does, in a line. */}
      <details>
        <summary className="w-fit cursor-pointer rounded-sm text-[13px] text-foreground/75 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40">
          {t("after.title")}
        </summary>
        <ul className="mt-2 flex list-disc flex-col gap-1 pl-5 text-[12.5px] leading-relaxed text-foreground/75">
          {isWholePackage(plan) ? (
            <>
              <li>
                {t("after.package.add", {
                  kind: kindWord.toLowerCase(),
                  edits: editsOf(plan),
                })}
              </li>
              <li>
                {t(partly ? "after.package.partly" : "after.package.stamp")}
              </li>
              {/* A renderer bundle keeps the version it replaces on the pod. */}
              <li>
                {plan.kind === "renderer-bundle"
                  ? t("after.undo")
                  : t("after.package.noUndo", {
                      edits: editsOf(plan),
                    })}
              </li>
            </>
          ) : (
            <>
              <li>{t("after.write", { kind: kindWord.toLowerCase() })}</li>
              <li>{t("after.baseline")}</li>
              <li>{t("after.undo")}</li>
            </>
          )}
          <li>{t("after.agents")}</li>
        </ul>
      </details>

      <DecisionBar
        plan={plan}
        decision={decision}
        failed={outcome.kind === "failed"}
        failedWhy={outcome.kind === "failed" ? outcome.why : null}
        busy={busy}
        onApply={() => void onApply()}
        onStop={() => setStopping(true)}
      />

      <ConfirmModal
        isOpen={stopping}
        onClose={() => setStopping(false)}
        onConfirm={() => void onStop()}
        title={t("stop.title", { name: plan.name })}
        consequence={t("stop.body")}
        confirmLabel={t("stop.confirm")}
        confirmColor="warning"
        isPending={detach.isPending}
      />
    </>
  );
}

/**
 * A capability update said as actions (`plan.actions`): what it adds,
 * changes and removes, names one disclosure away, then each change that can
 * break something on the pod, with a door to it. `brief` (What's new) says
 * the counts and the warning only.
 */
function ActionChanges({
  t,
  actions,
  brief = false,
}: {
  t: TFunction<typeof en>;
  actions: NonNullable<PackageUpdatePlan["actions"]>;
  brief?: boolean;
}) {
  const locale = useConsoleLocale();
  const words = actionChangeWords(t, actions, locale);
  if (words.unread) {
    return <p className="text-[12.5px] text-status-stale">{words.unread}</p>;
  }
  const warning =
    words.breaking.length > 0 ? (
      <p className="flex items-center gap-1.5 text-[13px] font-medium text-status-stale">
        <CircleAlert size={14} aria-hidden />
        {t("actions.breaking", { n: words.breaking.length })}
      </p>
    ) : null;
  if (brief) {
    return (
      <div className="flex flex-col gap-1">
        <p className="text-[12.5px] text-foreground/75">
          {words.lines.length > 0
            ? words.lines.map((l) => l.text).join(" · ")
            : t("actions.none")}
        </p>
        {warning}
      </div>
    );
  }
  return (
    <section className="flex flex-col gap-2" data-action-changes>
      <h3 className="text-[14px] font-medium tracking-tight text-foreground">
        {t("actions.title")}
      </h3>
      {words.lines.length === 0 ? (
        <p className="text-[12.5px] text-foreground/70">{t("actions.none")}</p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {words.lines.map((line) => (
            <li key={line.key} className="flex flex-col gap-1">
              <span className="text-[13px] text-foreground">{line.text}</span>
              <details className="pl-3">
                <summary className="w-fit cursor-pointer rounded-sm text-[12px] text-primary">
                  {t("actions.seeThem")}
                </summary>
                <ul className="mt-1 flex flex-col gap-0.5 text-[12px] text-foreground/70">
                  {line.items.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </details>
            </li>
          ))}
        </ul>
      )}
      {warning && (
        <div className="flex flex-col gap-2 rounded-lg bg-status-stale/15 p-3">
          {warning}
          {words.breaking.map((b) => (
            <div key={b.action} className="flex flex-col gap-1">
              <span className="text-[12.5px] text-foreground">{b.text}</span>
              <ul className="flex flex-col gap-0.5 pl-3">
                {b.usedBy.map((u) => (
                  <li key={u.key}>
                    <Link
                      href={u.href}
                      className="text-[12.5px] text-primary hover:underline"
                    >
                      {u.text}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
          <p className="text-[12px] text-foreground/70">
            {t("actions.breakingNote")}
          </p>
        </div>
      )}
    </section>
  );
}

function reviewSummary(
  t: TFunction<typeof en>,
  group: ReturnType<typeof summaryMark>["group"],
  kind: string,
  plan: PackageUpdatePlan
): string {
  const k = kind.toLowerCase();
  if (onlyWaitsForSetup(plan) && group !== "consent" && group !== "approval")
    return setupIsThere(plan)
      ? t("setup.readySummary")
      : t("setup.summary", { n: plan.waitsForSetup?.length ?? 1 });
  if (plan.unfinished && group !== "consent" && group !== "approval")
    return t("stopped.summary", { edits: editsOf(plan) });
  if (isWholePackage(plan) && group !== "consent" && group !== "approval") {
    return t("review.summary.package", {
      kind: k,
      edits: editsOf(plan),
    });
  }
  switch (group) {
    case "choice":
      return t("review.summary.choose", { kind: k });
    case "consent":
      return t("review.summary.consent");
    case "approval":
      return t("group.approval.meta");
    case "nothing":
      return t("review.summary.yours", { kind: k });
    default:
      return t("review.summary.auto", { kind: k });
  }
}

function Queue({
  queue,
}: {
  queue: NonNullable<ReturnType<typeof queuePosition>>;
}) {
  const t = useT(CATALOGS);
  const step = (
    slug: string | null,
    label: string,
    Icon: typeof ChevronLeft
  ) =>
    slug ? (
      <Link
        href={packageUpdateHref(slug)}
        aria-label={label}
        title={label}
        className="flex h-7 w-7 items-center justify-center rounded-md text-foreground/70 ring-1 ring-inset ring-foreground/10 hover:bg-foreground/[0.05] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
      >
        <Icon aria-hidden className="h-4 w-4" />
      </Link>
    ) : (
      <span
        aria-hidden
        className="flex h-7 w-7 items-center justify-center rounded-md text-foreground/25 ring-1 ring-inset ring-foreground/[0.06]"
      >
        <Icon className="h-4 w-4" />
      </span>
    );
  return (
    <div className="flex items-center gap-1.5 text-[12.5px] tabular-nums text-foreground/65">
      <span>
        {t("review.queue", { index: queue.index, total: queue.total })}
      </span>
      {step(queue.previous, t("review.previous"), ChevronLeft)}
      {step(queue.next, t("review.next"), ChevronRight)}
    </div>
  );
}

/** What it waits for: each account the pod knows is a door to its own page. */
function SetupNeeds({
  t,
  plan,
}: {
  t: TFunction<typeof en>;
  plan: PackageUpdatePlan;
}) {
  const { missing, unchecked, others } = setupLeft(plan);
  const doors = (accounts: SetupAccount[]) =>
    accounts.map((account, i) => (
      <Fragment key={account.key}>
        {i > 0 && ", "}
        <Link
          href={setupHref(account)}
          className="font-medium underline underline-offset-2"
        >
          {account.need}
        </Link>
      </Fragment>
    ));
  if (missing.length + unchecked.length + others.length === 0)
    return t("setup.there");
  return (
    <>
      {missing.length + others.length > 0 && (
        <>
          {t("setup.waits")} {doors(missing)}
          {missing.length > 0 && others.length > 0 && ", "}
          {others.join(", ")}.{" "}
          {t("setup.finish", { n: missing.length + others.length })}{" "}
        </>
      )}
      {unchecked.length > 0 && (
        <>
          {t("setup.unchecked", { n: unchecked.length })} {doors(unchecked)}.
        </>
      )}
    </>
  );
}

/** The add-on's own page takes the key, or signs in. */
const setupHref = (account: { key: string }) =>
  catalogDetailHref({
    kind: "capability",
    slug: account.key,
    source: OFFICIAL_SOURCE_ID,
  });

function Notice({
  tone,
  children,
}: {
  tone: "warning" | "danger";
  children: ReactNode;
}) {
  return (
    <div
      role="alert"
      className={`flex flex-wrap items-center gap-2 rounded-lg px-4 py-3 text-[13px] ring-1 ring-inset ${
        tone === "warning"
          ? "bg-status-stale/10 ring-status-stale/30"
          : "bg-status-down/10 ring-status-down/30"
      }`}
    >
      <CircleAlert
        aria-hidden
        className={`h-4 w-4 shrink-0 ${tone === "warning" ? "text-status-stale" : "text-status-down"}`}
      />
      {children}
    </div>
  );
}

/**
 * The decision bar, pinned to the window's bottom like a proposal's: what
 * applying does in one line, "Stop updates" and "Not now" quiet, and ONE
 * named primary ("Update skill", or "Keep mine" when nothing would change).
 */
function DecisionBar({
  plan,
  decision,
  failed,
  failedWhy,
  busy,
  onApply,
  onStop,
}: {
  plan: PackageUpdatePlan;
  decision: Decision;
  failed: boolean;
  /** The pod's sentence for a refusal Try again cannot fix (an invalid catalog definition). */
  failedWhy?: string | null;
  busy: boolean;
  onApply: () => void;
  onStop: () => void;
}) {
  const t = useT(CATALOGS);
  const { space, backHref } = useSpace();
  const notNow = useNotNow(space);
  const skip = useSkipUpdate();
  const router = useRouter();
  const blocked = decision.blocked !== null;
  const line = plan.waitsFor
    ? t(plan.waitsFor === "owner" ? "bar.owner" : "bar.nobody")
    : decision.blocked === "choices"
      ? t("bar.missing", {
          n: decision.missing.length,
          fields: decision.missing.join(", "),
        })
      : decision.blocked === "version"
        ? t("bar.version")
        : decision.blocked === "records"
          ? t("bar.records")
          : nothingButSetup(plan)
            ? null
            : isWholePackage(plan)
              ? t(
                  [plan, ...(plan.spaces ?? [])].some((s) => s.choices?.length)
                    ? "bar.ticked"
                    : "bar.package",
                  { edits: editsOf(plan) }
                )
              : [
                  decision.primary === "keep"
                    ? t("bar.nothing")
                    : t("bar.update", { changing: decision.changing }),
                  decision.primary === "update" && decision.keeping > 0
                    ? t("bar.keep", { keeping: decision.keeping })
                    : null,
                  decision.recordsSkipped > 0
                    ? t("bar.withoutRecords", { n: decision.recordsSkipped })
                    : null,
                ]
                  .filter(Boolean)
                  .join(" · ");
  // The next move is the setup, until the pod sees every account there.
  const toSetUp = onlyWaitsForSetup(plan)
    ? setupLeft(plan).missing[0]
    : undefined;
  const primaryLabel =
    decision.primary === "keep"
      ? t("bar.keepMine")
      : t("bar.primary", { kind: catalogKindLabel(plan.kind).toLowerCase() });

  return (
    <div
      data-review-decision=""
      className="sticky bottom-0 z-10 -mx-4 flex flex-col gap-2 border-t border-foreground/[0.06] bg-background px-4 py-3 sm:-mx-6 sm:px-6"
    >
      {failed && (
        <p role="alert" className="text-[12.5px] text-status-down">
          {failedWhy ?? t("apply.failed")}
        </p>
      )}
      {line && (
        <p aria-live="polite" className="text-[12.5px] text-foreground/80">
          {line}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {/* "Stop updates" detaches rows; a space or capability has none. */}
        {!isWholePackage(plan) && (
          <Button
            size="sm"
            variant="light"
            radius="md"
            isDisabled={busy}
            onPress={onStop}
          >
            {t("bar.stop")}
          </Button>
        )}
        {/* The owner's no: this version is not offered again. */}
        {space && plan.latestVersion && (
          <Button
            size="sm"
            variant="light"
            radius="md"
            isDisabled={busy || skip.isPending}
            onPress={() =>
              skip.mutate(
                {
                  slug: plan.slug,
                  workspaceId: space,
                  expectedVersion: plan.latestVersion!,
                },
                { onSuccess: () => router.push(backHref) }
              )
            }
          >
            {t("bar.skip")}
          </Button>
        )}
        <Button
          as={Link}
          href={backHref}
          size="sm"
          variant="flat"
          radius="md"
          // It leaves "Needs you" until the next version; the update stays.
          onPress={() => {
            if (isWholePackage(plan)) notNow.mutate(plan.slug);
          }}
        >
          {t("bar.notNow")}
        </Button>
        {!plan.waitsFor && (
          <Button
            size="sm"
            {...(toSetUp
              ? { variant: "light" as const }
              : { color: "primary" as const })}
            radius="md"
            isDisabled={blocked || busy}
            isLoading={busy}
            onPress={onApply}
          >
            {busy ? t("bar.applying") : primaryLabel}
          </Button>
        )}
        {toSetUp && (
          <Button
            as={Link}
            href={setupHref(toSetUp)}
            size="sm"
            color="primary"
            radius="md"
          >
            {t("setup.open", { name: toSetUp.name })}
          </Button>
        )}
      </div>
    </div>
  );
}

/** The pod's own lines for one space (`PackageUpdatePlan.spaces`). */
function SpaceChanges({
  t,
  space,
  ticked,
  disabled,
  onTick,
  onUnfold,
}: {
  t: TFunction<typeof en>;
  space: NonNullable<PackageUpdatePlan["spaces"]>[number];
  ticked: ReadonlySet<string>;
  disabled: boolean;
  onTick: (id: string, on: boolean) => void;
  onUnfold: (ids: string[]) => void;
}) {
  return (
    <section className="flex flex-col gap-2" data-space-changes>
      <h3 className="type-row-title font-medium tracking-tight text-foreground">
        {t("space.title", { name: space.name })}
      </h3>
      <dl className="flex flex-col gap-3 rounded-lg bg-foreground/[0.02] p-4 ring-1 ring-inset ring-foreground/10">
        {space.changes.map((change) => (
          <div key={change.path} className="flex flex-col gap-0.5">
            <dt className="type-meta text-foreground/65">{change.label}</dt>
            {(Array.isArray(change.after) ? change.after : [change.after]).map(
              (line) => (
                <dd key={String(line)} className="type-caption text-foreground">
                  {String(line)}
                </dd>
              )
            )}
          </div>
        ))}
      </dl>
      <ChoiceBoxes
        title={t("space.choices")}
        reaches={t("space.reaches")}
        foldTitle={(n) => t("space.saidNo", { n })}
        onUnfold={onUnfold}
        choices={space.choices}
        ticked={ticked}
        disabled={disabled}
        onTick={onTick}
      />
      {!space.choices && (
        <p className="type-meta text-foreground/75">{t("space.unread")}</p>
      )}
      {space.choices?.some(
        (c) => c.id.startsWith("move:") && (!c.saidNo || ticked.has(c.id))
      ) && (
        <p className="pt-1 type-meta text-foreground/65">{t("space.moves")}</p>
      )}
    </section>
  );
}

/** After the decision: what happened, Undo, and where to go next. */
function Receipt({
  plan,
  outcome,
  afterYes,
  onNewChoices,
  next,
}: {
  plan: PackageUpdatePlan;
  afterYes: AfterYes;
  /** Set when a box is still asked: new, or not settled by their answer. */
  onNewChoices?: () => void;
  outcome: Extract<Outcome, { kind: "receipt" } | { kind: "stopped" }>;
  next: string | null;
}) {
  const t = useT(CATALOGS);
  const { space, backHref } = useSpace();
  const undo = useUndoPackageUpdate();
  const [undone, setUndone] = useState<
    "undone" | "proposed" | "conflict" | "expired" | "failed" | null
  >(null);

  const nextDoor = next ? (
    <Button
      as={Link}
      href={packageUpdateHref(next)}
      size="sm"
      color="primary"
      radius="md"
    >
      {t("receipt.next")}
    </Button>
  ) : (
    <Button as={Link} href={backHref} size="sm" color="primary" radius="md">
      {space ? t("receipt.space") : t("receipt.all")}
    </Button>
  );

  let headline: string;
  let detail: string | null = null;
  let undoable: string | null = null;
  let request: string | null = null;
  if (outcome.kind === "stopped") {
    headline = t("stop.done", { name: plan.name });
  } else if (outcome.result.status === "proposed") {
    headline = t("receipt.proposed");
    // One request opens itself; several (one per row) are in Requests.
    const [only, ...others] = outcome.result.proposalIds;
    request =
      only !== undefined && others.length === 0
        ? `/proposal/${encodeURIComponent(only)}`
        : navHref("review");
  } else if (
    afterYes !== "done" &&
    // The owner's half is done, and only a pod admin's answer is missing.
    !(
      afterYes === "open" &&
      plan.answered?.owner &&
      !plan.answered.admin &&
      plan.forAdmin?.length
    )
  ) {
    // Never "Updated": it is still offered, or nobody could read whether it is.
    headline = t(afterYes === "open" ? "receipt.open" : "receipt.unread", {
      name: plan.name,
    });
    detail = outcome.result.warning ?? null;
  } else {
    const r = outcome.result.receipt;
    const changed = [
      ...new Set((r?.changes ?? []).map((c) => packageFieldLabel(c.field))),
    ];
    // Finished, nothing waits: the plan on screen is the one before the yes.
    const waiting =
      afterYes === "done" || plan.answered?.admin
        ? 0
        : (plan.forAdmin?.length ?? 0);
    headline =
      waiting > 0
        ? t("receipt.partly", { name: plan.name })
        : t("receipt.applied", {
            name: plan.name,
            version: r?.toVersion ?? plan.latestVersion ?? "",
          });
    detail =
      waiting > 0
        ? [t("receipt.partly.detail", { n: waiting }), outcome.result.warning]
            .filter(Boolean)
            .join(" ")
        : isWholePackage(plan)
          ? [
              t("receipt.package", { edits: editsOf(plan) }),
              outcome.result.warning,
            ]
              .filter(Boolean)
              .join(" ")
          : outcome.changedNothing || changed.length === 0
            ? t("receipt.nothing")
            : t("receipt.changed", { fields: changed.join(", ") });
    undoable = r && changed.length > 0 ? r.id : null;
  }

  async function onUndo(receiptId: string) {
    try {
      const res = await undo.mutateAsync({ receiptId });
      setUndone(res.status === "proposed" ? "proposed" : "undone");
    } catch (err) {
      const failure = updateFailureOf(err);
      setUndone(
        failure === "conflict" || failure === "expired" ? failure : "failed"
      );
    }
  }

  return (
    <section
      role="status"
      className="flex flex-col gap-2 rounded-lg bg-foreground/[0.02] p-4 ring-1 ring-inset ring-foreground/10"
    >
      <p className="text-[15px] font-medium text-foreground">{headline}</p>
      {detail && <p className="text-[13px] text-foreground/75">{detail}</p>}
      {outcome.kind === "receipt" &&
        outcome.result.status === "applied" &&
        outcome.result.guidesOff?.map((guidesOff, i) => (
          <GuidesLeftOff key={i} guidesOff={guidesOff} />
        ))}
      {undone && (
        <p
          className={`text-[13px] ${undone === "undone" || undone === "proposed" ? "text-foreground/75" : "text-status-down"}`}
        >
          {undone === "undone"
            ? t("receipt.undone", { name: plan.name })
            : undone === "proposed"
              ? t("receipt.proposed")
              : undone === "conflict"
                ? t("receipt.undoChanged")
                : undone === "expired"
                  ? t("receipt.undoExpired")
                  : t("receipt.undoFailed")}
        </p>
      )}
      {/* A skill they just opened to every space: who, and its Undo. */}
      {outcome.kind === "receipt" &&
        outcome.opened.map((id) => <SkillOpened key={id} skillId={id} />)}
      <div className="mt-1 flex flex-wrap items-center gap-2">
        {onNewChoices ? (
          <Button size="sm" color="primary" radius="md" onPress={onNewChoices}>
            {t("receipt.newChoices")}
          </Button>
        ) : (
          nextDoor
        )}
        {request && (
          <Button as={Link} href={request} size="sm" variant="flat" radius="md">
            {t("receipt.openRequest")}
          </Button>
        )}
        {undoable && undone !== "undone" && undone !== "proposed" && (
          <Button
            size="sm"
            variant="flat"
            radius="md"
            isLoading={undo.isPending}
            onPress={() => void onUndo(undoable)}
          >
            {undo.isPending ? t("receipt.undoing") : t("receipt.undo")}
          </Button>
        )}
      </div>
    </section>
  );
}
