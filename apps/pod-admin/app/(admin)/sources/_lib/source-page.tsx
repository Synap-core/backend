"use client";

/**
 * The Source page: ONE of the caller's connected sources, so they can steer
 * what it brings in and check what it brought (Sources design be766def §4,
 * slice S5; approved preview c913d8aa). An Object page, column + rail:
 *
 *   header   name, ONE state chip (the phase word from the vocabulary), one
 *            sentence, the next move (`sourceState`), ⋯ (sync now, its tool)
 *   kinds    the kinds it brings (its rows of `connectors.syncStatus`)
 *   in       what comes in of the kind: what it skips (the person's rules,
 *            `connectors.intakeRules`), where it lands, whether it asks first
 *   feed     what came in (`connectors.sourceFeed`): ONE outcome chip, the
 *            rows newest first, Load more
 *   rail     at rest: what it may reach and its facts; else ONE side: the
 *            rules panel of the kind, or the trail of the selected row
 *
 * Every read has its own loading, failed (with Retry) and empty answer: a
 * failed read is never drawn as empty. The doors behind the page are the
 * owner's, so another member's connection says so instead of drawing a page
 * that fails section by section.
 */

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState, type ReactNode } from "react";
import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
  Input,
  addToast,
} from "@heroui/react";
import { MoreHorizontal, Plug } from "lucide-react";
import {
  resolveObjectNoun,
  resolveObjectNounPlural,
  resolveStatusLabel,
} from "@synap-core/types/vocabulary";
import { DAY_MS } from "@synap-core/types/time";
import type { TFunction } from "@synap-core/types/i18n";
import type { SourceRemedy } from "@synap-core/types/failures";
import { trpc } from "../../../../lib/trpc";
import { navHref } from "../../../../lib/console-nav";
import { navWord } from "../../components/copy";
import {
  formatDate,
  formatRelative,
  readableError,
} from "../../../../lib/format";
import { useT } from "../../../../lib/i18n/locale-provider";
import { useReauthOnUnauthorized } from "../../../_lib/object/use-reauth";
import { useConsoleRole } from "../../components/side-nav-role";
import { FormModal } from "../../components/form-modal";
import { ObjectPage } from "../../../_lib/object/object-page";
import { FactsGrid } from "../../../_lib/object/facts-grid";
import { objectPage } from "../../../_lib/object/content/markdown-model";
import { PageShell, PageSkeleton } from "../../components/page-header";
import {
  ResourceRow,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../components/resource-row";
import { SectionCard } from "../../components/section-card";
import { SegmentedChoice } from "../../components/segmented-choice";
import { FilterChip, ListCard, ListToolbar } from "../../components/list-page";
import { StopNote } from "../../components/stop-note";
import { REACH_CATALOGS } from "./reach-copy";
import { ReachDetail } from "./reach-view";
import { SOURCE_CATALOGS } from "./source-copy";
import {
  connectionRows,
  lastRunSkippedLine,
  landsIn,
  localDate,
  outcomeTone,
  rereadDefaultDate,
  rereadInvitation,
  rowsOfKind,
  ruleLabelMap,
  rulesOffered,
  skipWhy,
  skipWhyWords,
  skippedItemLabel,
  sourceState,
  startOfLocalDate,
  unchangedCount,
  type FeedRowInput,
  type KindIntakeInput,
  type SourceFailureView,
  type SkipWhy,
  type SourceStateView,
  type SyncRowInput,
} from "./source-page-model";
import type { Crumb } from "./service-page-model";
import { SOURCE_LIST_CATALOGS } from "./source-list-copy";
import { cardStateOfPhase } from "./source-list-model";
import { SourceRulesPanel } from "./source-rules-panel";
import { SourceTrailPanel } from "./source-trail-panel";
import { DisconnectModal } from "./disconnect-connection";
import {
  useConnectionFacts,
  type SourceConnectionFacts,
} from "./use-source-name";
import { personError } from "../../../_lib/person-error";

const FEED_PAGE = 30;
const OUTCOMES = [
  "created",
  "updated",
  "merged",
  "waiting",
  "skipped",
] as const;
type Outcome = (typeof OUTCOMES)[number];

type Side =
  { type: "rest" } | { type: "rules" } | { type: "trail"; row: FeedRowInput };

export function SourcePage({
  connectionId,
  serviceCrumb = null,
  extras,
}: {
  connectionId: string;
  /** The connection page's shared sections (last used, what uses it). */
  extras?: ReactNode;
  /** The service step of the breadcrumb; null = it names no service. */
  serviceCrumb?: Crumb | null;
}) {
  const t = useT(SOURCE_CATALOGS);
  const status = trpc.connectors.syncStatus.useQuery(undefined, {
    staleTime: 30_000,
    retry: false,
  });
  useReauthOnUnauthorized(status.error);
  const crumbs = (title: string) => [
    { label: navWord("sources"), href: navHref("sources") },
    ...(serviceCrumb ? [serviceCrumb] : []),
    { label: title },
  ];

  if (status.isLoading) {
    return (
      <PageShell width="wide">
        <PageSkeleton rows={4} label={navWord("sources")} />
      </PageShell>
    );
  }
  if (status.isError || !status.data) {
    return (
      <PageShell width="wide">
        <ObjectPage
          header={{
            kind: "source",
            title: t("read.failed"),
            breadcrumb: crumbs(t("read.failed")),
          }}
        >
          <ResourceRowError
            message={t("read.failed")}
            onRetry={() => void status.refetch()}
          />
        </ObjectPage>
      </PageShell>
    );
  }
  const rows = connectionRows(status.data, connectionId);
  if (rows.length === 0) {
    return (
      <PageShell width="wide">
        <ObjectPage
          header={{
            kind: "source",
            title: t("notYours.title"),
            breadcrumb: crumbs(t("notYours.title")),
          }}
        >
          <StopNote
            icon={Plug}
            title={t("notYours.title")}
            body={t("notYours.body")}
          />
          <Link
            href={navHref("sources")}
            className="self-start text-[12.5px] font-medium text-primary underline-offset-2 hover:underline"
          >
            {t("notYours.back")}
          </Link>
          <RemoveOrphan connectionId={connectionId} />
        </ObjectPage>
      </PageShell>
    );
  }
  return (
    <SourceBody
      connectionId={connectionId}
      rows={rows}
      crumbs={crumbs}
      extras={extras}
    />
  );
}

/**
 * A connection whose tool was removed brings nothing in, so it has no rows and
 * no page of its own: its owner (a pod admin reads it) can still remove it
 * from here.
 */
function RemoveOrphan({ connectionId }: { connectionId: string }) {
  const t = useT(SOURCE_CATALOGS);
  const router = useRouter();
  const facts = useConnectionFacts().factsOf(connectionId);
  const [open, setOpen] = useState(false);
  if (!facts?.orphan || !facts.ownedByCaller) return null;
  return (
    <>
      <Button
        size="sm"
        variant="flat"
        color="danger"
        radius="md"
        className="self-start"
        onPress={() => setOpen(true)}
      >
        {t("disconnect.orphanItem")}
      </Button>
      <DisconnectModal
        brokerConnectionId={facts.connectionId}
        name={facts.sourceName}
        orphan
        isOpen={open}
        onClose={() => setOpen(false)}
        onDone={() => router.push(navHref("sources"))}
      />
    </>
  );
}

function SourceBody({
  connectionId,
  rows,
  crumbs,
  extras,
}: {
  extras?: ReactNode;
  connectionId: string;
  rows: SyncRowInput[];
  crumbs: (title: string) => { label: string; href?: string }[];
}) {
  const t = useT(SOURCE_CATALOGS);
  const tReach = useT(REACH_CATALOGS);
  const tList = useT(SOURCE_LIST_CATALOGS);
  const intake = trpc.connectors.intakeRules.useQuery(
    { connectionId },
    { staleTime: 30_000, retry: false }
  );
  const facts = useConnectionFacts();
  const spaces = trpc.workspaces.list.useQuery(undefined, {
    staleTime: 60_000,
    retry: false,
  });
  const syncNow = trpc.connectors.syncNow.useMutation();
  const utils = trpc.useUtils();
  const router = useRouter();
  const [disconnecting, setDisconnecting] = useState(false);

  const kinds = useMemo(() => [...new Set(rows.map((r) => r.kind))], [rows]);
  const [picked, setPicked] = useState<string | null>(null);
  const kind = picked && kinds.includes(picked) ? picked : kinds[0]!;
  const [side, setSide] = useState<Side>({ type: "rest" });

  const intakeKinds: KindIntakeInput[] = intake.data?.kinds ?? [];
  const kindIntake = intakeKinds.find((k) => k.kind === kind) ?? null;
  const labels = useMemo(() => ruleLabelMap(intakeKinds), [intakeKinds]);
  const state = sourceState(rows, {
    rulesOffered: !!intake.data && rulesOffered(intakeKinds),
  });

  // The ONE name of the source: the service, never the broker (defect 6).
  const name = rows[0]!.sourceName;
  const isAdmin = useConsoleRole() === "admin";
  // An admin reads the pod's registry row (reach, tool, owner). A member's
  // page holds only their own rows, so the connection is theirs by
  // construction and no reach or tool is drawn.
  const connection: SourceConnectionFacts | null = isAdmin
    ? facts.factsOf(connectionId)
    : {
        connectionId,
        ownedByCaller: true,
        orphan: false,
        sourceName: name,
        capabilityId: null,
        capabilityName: null,
        workspaceId: null,
        createdAt: "",
      };
  const spaceName = (id: string | null) =>
    id
      ? ((spaces.data ?? []).find((s) => s.id === id)?.name ??
        resolveObjectNoun("workspace"))
      : t("space.pod");
  const skipReason = (reason: string) =>
    skipWhy(reason, labels, t("trial.byMapping"));

  const runSync = () =>
    syncNow.mutate(
      { connectionId },
      {
        onSuccess: (r) => {
          addToast({
            title: t(r.enqueued ? "sync.queued" : "sync.debounced"),
            color: "default",
          });
          void utils.connectors.syncStatus.invalidate();
          void utils.connectors.sources.invalidate();
        },
        onError: () => addToast({ title: t("sync.failed"), color: "danger" }),
      }
    );

  const pickKind = (next: string) => {
    setPicked(next);
    setSide({ type: "rest" });
  };

  const rail =
    side.type === "rules" && kindIntake ? (
      <SourceRulesPanel
        key={`${kind}-rules`}
        connectionId={connectionId}
        intake={kindIntake}
        onClose={() => setSide({ type: "rest" })}
      />
    ) : side.type === "trail" ? (
      <SourceTrailPanel
        key={side.row.id}
        connectionId={connectionId}
        row={side.row}
        title={feedRowTitle(side.row, t)}
        skipReason={skipReason}
        spaceName={spaceName}
        onClose={() => setSide({ type: "rest" })}
      />
    ) : (
      <div className="flex flex-col gap-5">
        {isAdmin && (
          <section className="flex flex-col gap-1.5">
            <h3 className="text-[11px] font-medium uppercase tracking-[0.04em] text-foreground/65">
              {tReach("reach.fact")}
            </h3>
            {facts.query.isLoading ? (
              <ResourceRowSkeleton count={1} />
            ) : facts.query.isError ? (
              <ResourceRowError
                message={t("read.failed")}
                onRetry={() => void facts.query.refetch()}
              />
            ) : connection ? (
              <ReachDetail row={connection} />
            ) : (
              <span className="text-[12.5px] text-foreground/65">
                {tReach("reach.notRead")}
              </span>
            )}
          </section>
        )}
        <FactsGrid
          columns={2}
          facts={[
            ...(isAdmin && connection
              ? [
                  {
                    label: t("rail.connected"),
                    value: formatDate(connection.createdAt),
                  },
                ]
              : []),
            ...(intake.data
              ? intakeKinds.map((k) => ({
                  label: resolveObjectNounPlural(k.kind),
                  value:
                    k.exclude.length > 0
                      ? t("rail.rulesCount", { n: k.exclude.length })
                      : t("rail.rulesNone"),
                }))
              : []),
          ]}
        />
      </div>
    );

  return (
    <PageShell width="wide">
      <ObjectPage
        header={{
          kind: "source",
          title: name,
          summary: stateSummary(state, t, { service: name, isAdmin }),
          status: {
            kind: state.tone,
            // The list's word for the same connection (one state vocabulary).
            label: tList(`state.${cardStateOfPhase(state.phase)}`),
          },
          primaryAction: (
            <PrimaryMove
              state={state}
              service={name}
              isAdmin={isAdmin}
              editing={side.type === "rules"}
              onChoose={() => {
                // Open on the first kind its tool suggests rules for.
                const offered = intakeKinds.find((k) => k.suggested.length > 0);
                if (offered) setPicked(offered.kind);
                setSide({ type: "rules" });
              }}
              onSync={runSync}
              syncing={syncNow.isPending}
            />
          ),
          overflow: (
            <Dropdown placement="bottom-end">
              <DropdownTrigger>
                <Button
                  isIconOnly
                  size="sm"
                  variant="light"
                  radius="md"
                  aria-label={t("more.label")}
                  title={t("more.label")}
                >
                  <MoreHorizontal className="h-4 w-4" aria-hidden />
                </Button>
              </DropdownTrigger>
              <DropdownMenu aria-label={t("more.label")}>
                {[
                  <DropdownItem key="sync" onPress={runSync}>
                    {t("more.syncNow")}
                  </DropdownItem>,
                  ...(connection?.capabilityId
                    ? [
                        <DropdownItem
                          key="tool"
                          href={
                            objectPage("capability", connection.capabilityId) ??
                            undefined
                          }
                        >
                          {t("more.openTool")}
                        </DropdownItem>,
                      ]
                    : []),
                  ...(connection?.ownedByCaller
                    ? [
                        <DropdownItem
                          key="disconnect"
                          className="text-danger"
                          color="danger"
                          onPress={() => setDisconnecting(true)}
                        >
                          {t("disconnect.item")}
                        </DropdownItem>,
                      ]
                    : []),
                ]}
              </DropdownMenu>
            </Dropdown>
          ),
          breadcrumb: crumbs(name),
        }}
        rail={rail}
        railLabel={name}
      >
        {connection?.ownedByCaller && (
          <DisconnectModal
            brokerConnectionId={connection.connectionId}
            name={name}
            orphan={connection.orphan}
            isOpen={disconnecting}
            onClose={() => setDisconnecting(false)}
            onDone={() => router.push(navHref("sources"))}
          />
        )}
        {state.failure?.detail && (
          <FailureDetails detail={state.failure.detail} />
        )}
        {kinds.length > 1 && (
          <SegmentedChoice
            radio
            ariaLabel={t("kinds.label")}
            options={kinds.map((k) => ({
              key: k,
              label: resolveObjectNounPlural(k),
            }))}
            active={kind}
            onSelect={pickKind}
          />
        )}
        <IntakeSection
          kind={kind}
          row={rows.find((r) => r.kind === kind)!}
          intake={intake}
          kindIntake={kindIntake}
          connectionId={connectionId}
          toolName={name}
          spaceName={spaceName}
          offersChoose={state.primary.kind === "choose"}
          editing={side.type === "rules"}
          onEdit={() => setSide({ type: "rules" })}
        />
        {/* One state at a time: while its rules are edited, the page is
            about what comes in; what came in returns with the panel's close. */}
        {side.type !== "rules" && (
          <FeedSection
            key={kind}
            connectionId={connectionId}
            kind={kind}
            unchanged={unchangedCount(rows.find((r) => r.kind === kind))}
            waiting={state.phase === "review_ready"}
            selectedId={side.type === "trail" ? side.row.id : null}
            onSelect={(row) => setSide({ type: "trail", row })}
            skipReason={skipReason}
            spaceName={spaceName}
          />
        )}
        {extras}
      </ObjectPage>
    </PageShell>
  );
}

type T = TFunction<typeof SOURCE_CATALOGS.en>;

function stateSummary(
  state: SourceStateView,
  t: T,
  who: { service: string; isAdmin: boolean }
): string {
  if (state.failure) return failureSentence(state.failure, t, who);
  switch (state.phase) {
    case "synced":
      return state.lastRunAt
        ? t("summary.synced", { when: formatRelative(state.lastRunAt) })
        : t("summary.synced.never");
    case "needs_reauth":
    case "failed":
      // A failure always carries its remedy (above).
      return t("failure.our_bug");
    case "waiting":
      // A wait always carries its remedy (above).
      return t("failure.temporary");
    default:
      return t(`summary.${state.phase}`);
  }
}

/** ONE sentence per remedy, never the raw error (Sources wave 9783abbc, defect 5). */
export function failureSentence(
  failure: SourceFailureView,
  t: T,
  who: { service: string; isAdmin: boolean }
): string {
  const service = who.service;
  switch (failure.remedy) {
    case "provider_setup":
      return t(
        who.isAdmin
          ? "failure.provider_setup"
          : "failure.provider_setup.member",
        { service }
      );
    case "rate_limit":
      return failure.retryAt
        ? t("failure.rate_limit.until", {
            service,
            when: formatRelative(failure.retryAt),
          })
        : t("failure.rate_limit", { service });
    case "reconnect":
      return t("failure.reconnect", { service });
    case "permission":
      return t("failure.permission");
    case "choose_space":
      return t("failure.choose_space");
    case "temporary":
      return t("failure.temporary");
    case "our_bug":
      return t("failure.our_bug");
  }
}

/** A failure's remedy in a few words, for a row of a list. */
export function remedyShort(
  remedy: SourceRemedy,
  t: T,
  service: string
): string {
  switch (remedy) {
    case "reconnect":
      return t("remedy.reconnect");
    case "provider_setup":
      return t("remedy.provider_setup", { service });
    case "permission":
      return t("remedy.permission");
    case "choose_space":
      return t("remedy.choose_space");
    case "rate_limit":
      return t("remedy.rate_limit", { service });
    case "temporary":
      return t("remedy.temporary");
    case "our_bug":
      return t("remedy.our_bug");
  }
}

/** The raw error of a failure: behind "Details", never the headline. */
function FailureDetails({ detail }: { detail: string }) {
  const t = useT(SOURCE_CATALOGS);
  return (
    <details className="text-[12.5px]">
      <summary className="min-h-11 cursor-pointer select-none py-2.5 font-medium text-foreground/70">
        {t("failure.details")}
      </summary>
      <pre className="whitespace-pre-wrap break-words rounded-md bg-foreground/[0.04] p-2 font-mono text-[11.5px] text-foreground/80">
        {detail}
      </pre>
    </details>
  );
}

/** The header's next move: ONE filled button, or nothing. */
function PrimaryMove({
  state,
  service,
  isAdmin,
  editing,
  onChoose,
  onSync,
  syncing,
}: {
  state: SourceStateView;
  service: string;
  isAdmin: boolean;
  editing: boolean;
  onChoose: () => void;
  onSync: () => void;
  syncing: boolean;
}) {
  const t = useT(SOURCE_CATALOGS);
  // While a panel is open its own Save is the one filled button.
  if (editing) return null;
  const p = state.primary;
  switch (p.kind) {
    case "review":
      return (
        <Button
          as={Link}
          size="sm"
          radius="md"
          color="primary"
          href={
            p.proposalIds.length === 1
              ? navHref("review", { focus: p.proposalIds[0] })
              : navHref("review")
          }
        >
          {p.proposalIds.length === 1
            ? t("primary.reviewOne")
            : t("primary.reviewMany", { n: p.proposalIds.length })}
        </Button>
      );
    case "remedy":
      return (
        <RemedyAction
          failure={p.failure}
          service={service}
          isAdmin={isAdmin}
          onSync={onSync}
          syncing={syncing}
        />
      );
    case "choose":
      return (
        <Button size="sm" radius="md" color="primary" onPress={onChoose}>
          {t("primary.choose")}
        </Button>
      );
    default:
      return null;
  }
}

/**
 * The ONE action of a failure's remedy; nothing when the remedy has none the
 * viewer can take (a member before a provider setup: the sentence asks them
 * to ask their pod admin; a reconnect with no known door: the sentence says
 * where).
 */
function RemedyAction({
  failure,
  service,
  isAdmin,
  onSync,
  syncing,
}: {
  failure: SourceFailureView;
  service: string;
  isAdmin: boolean;
  onSync: () => void;
  syncing: boolean;
}) {
  const t = useT(SOURCE_CATALOGS);
  const a = failure.action;
  switch (a.kind) {
    case "reconnect":
      return a.href ? (
        <Button as={Link} size="sm" radius="md" color="primary" href={a.href}>
          {t("action.reconnect")}
        </Button>
      ) : null;
    case "provider_setup":
      return isAdmin && a.href ? (
        <Button
          as="a"
          size="sm"
          radius="md"
          color="primary"
          href={a.href}
          target="_blank"
          rel="noopener noreferrer"
        >
          {t("action.provider_setup", { service })}
        </Button>
      ) : null;
    case "permission":
      return a.proposalId || a.href ? (
        <Button
          as={Link}
          size="sm"
          radius="md"
          color="primary"
          href={
            a.proposalId
              ? navHref("review", { focus: a.proposalId })
              : (a.href as string)
          }
        >
          {t("action.permission")}
        </Button>
      ) : null;
    case "sync": {
      // A rate limit: the provider named when; the button waits until then.
      const waits = !!a.notBefore && Date.parse(a.notBefore) > Date.now();
      // While it waits the move cannot apply: absent, not disabled.
      return waits ? null : (
        <Button
          size="sm"
          radius="md"
          color="primary"
          isLoading={syncing}
          onPress={onSync}
        >
          {t("primary.syncAgain")}
        </Button>
      );
    }
  }
}

// ─── What comes in ──────────────────────────────────────────────────

function IntakeSection({
  connectionId,
  kind,
  row,
  intake,
  kindIntake,
  toolName,
  spaceName,
  offersChoose,
  editing,
  onEdit,
}: {
  connectionId: string;
  kind: string;
  row: SyncRowInput;
  intake: {
    isLoading: boolean;
    isError: boolean;
    isFetching: boolean;
    refetch: () => unknown;
  };
  kindIntake: KindIntakeInput | null;
  toolName: string;
  spaceName: (id: string | null) => string;
  /** The header already offers to choose: no second door here. */
  offersChoose: boolean;
  /** Its rules are open in the rail: the panel holds the moves. */
  editing: boolean;
  onEdit: () => void;
}) {
  const t = useT(SOURCE_CATALOGS);
  const [rereading, setRereading] = useState(false);
  const lands = landsIn(row);
  const space =
    !editing && lands.kind === "space"
      ? objectPage("workspace", lands.workspaceId)
      : null;
  const exclude = kindIntake?.exclude ?? [];
  const suggested = kindIntake?.suggested ?? [];
  const kinds = resolveObjectNounPlural(kind).toLowerCase();
  const invitation = rereadInvitation(row);
  // Bringing a kind in again moves its run: only for a kind that runs.
  const mayReread = row.enabled && !editing;

  return (
    <SectionCard
      title={t("in.title", { kind: resolveObjectNounPlural(kind) })}
      actions={
        editing ? undefined : (
          <span className="flex items-center gap-1">
            {kindIntake && !kindIntake.error && !offersChoose && (
              <Button size="sm" variant="light" radius="md" onPress={onEdit}>
                {t("in.edit")}
              </Button>
            )}
            {mayReread && (
              <Dropdown placement="bottom-end">
                <DropdownTrigger>
                  <Button
                    isIconOnly
                    size="sm"
                    variant="light"
                    radius="md"
                    aria-label={t("in.more")}
                    title={t("in.more")}
                  >
                    <MoreHorizontal className="h-4 w-4" aria-hidden />
                  </Button>
                </DropdownTrigger>
                <DropdownMenu aria-label={t("in.more")}>
                  <DropdownItem key="reread" onPress={() => setRereading(true)}>
                    {t("reread.open")}
                  </DropdownItem>
                </DropdownMenu>
              </Dropdown>
            )}
          </span>
        )
      }
    >
      <dl className="grid grid-cols-[minmax(6rem,auto)_1fr] gap-x-4 gap-y-3 text-[12.5px]">
        <dt className="text-foreground/65">{t("in.skips")}</dt>
        <dd className="min-w-0">
          {intake.isLoading ? (
            <ResourceRowSkeleton count={1} />
          ) : intake.isError ? (
            <ResourceRowError
              message={t("in.rulesReadFailed")}
              onRetry={() => void intake.refetch()}
            />
          ) : !kindIntake ? (
            <span className="flex flex-col gap-0.5">
              <span className="text-foreground/85">{t("in.noRules")}</span>
              <span className="text-foreground/65">{t("in.noRulesWhy")}</span>
            </span>
          ) : kindIntake.error ? (
            <ResourceRowError
              compact
              message={t("in.rulesFailed")}
              hint={
                readableError(kindIntake.error) && (
                  <span className="text-foreground/65">
                    {readableError(kindIntake.error)}
                  </span>
                )
              }
              retrying={intake.isFetching}
              onRetry={() => void intake.refetch()}
            />
          ) : exclude.length > 0 ? (
            <span className="flex flex-wrap gap-1.5">
              {exclude.map((r) => (
                <span
                  key={r.key}
                  title={r.description}
                  className="rounded-full bg-foreground/[0.06] px-2 py-0.5 text-[12px] text-foreground/85"
                >
                  {r.label}
                </span>
              ))}
            </span>
          ) : suggested.length > 0 ? (
            // INVITE: the person can fill it; the header's "Choose what
            // comes in", or this section's Edit, is the action.
            <span className="text-foreground/85">
              {t("in.invite", {
                tool: toolName,
                rules: suggested.map((r) => r.label).join(", "),
              })}
            </span>
          ) : (
            <span className="text-foreground/85">{t("in.skipsNone")}</span>
          )}
        </dd>

        <dt className="text-foreground/65">{t("in.landsIn")}</dt>
        <dd className="min-w-0">
          {lands.kind === "pod" ? (
            <span className="text-foreground/85">{t("in.pod", { kinds })}</span>
          ) : lands.kind === "channel" ? (
            <span className="text-foreground/85">{t("in.channel")}</span>
          ) : lands.kind === "unknown" ? (
            <span className="text-foreground/85">{t("in.unknown")}</span>
          ) : space ? (
            <Link
              href={space}
              className="font-medium text-foreground underline-offset-2 hover:underline"
            >
              {spaceName(lands.workspaceId)}
            </Link>
          ) : (
            <span className="text-foreground/85">
              {spaceName(lands.workspaceId)}
            </span>
          )}
        </dd>

        <dt className="text-foreground/65">{t("in.asks")}</dt>
        <dd className="text-foreground/85">
          {t(row.keepSyncing.enabled ? "in.asks.no" : "in.asks.yes")}
        </dd>
      </dl>

      {/* What the person decided, and what a run did not bring: said once,
          each with its one door. */}
      {row.lastImport?.decision === "declined" && (
        <p className="mt-3 text-[12.5px] text-foreground/65">
          {t("in.lastImportDeclined")}{" "}
          <Link
            href={navHref("review", { focus: row.lastImport.proposalId })}
            className="font-medium text-primary underline-offset-2 hover:underline"
          >
            {t("in.lastImportOpen")}
          </Link>
        </p>
      )}
      {invitation && mayReread && (
        <p className="mt-3 flex flex-wrap items-center gap-x-2 text-[12.5px] text-foreground/65">
          <span>
            {invitation.reason === "truncated"
              ? t("in.truncated", {
                  itemLimit: invitation.itemLimit,
                  kinds,
                  windowDays: invitation.windowDays,
                })
              : t("in.rateLimited", { service: toolName })}
          </span>
          <Button
            size="sm"
            variant="light"
            radius="md"
            className="-my-1"
            onPress={() => setRereading(true)}
          >
            {t("reread.open")}
          </Button>
        </p>
      )}
      {rereading && (
        <RereadModal
          connectionId={connectionId}
          kind={kind}
          defaultDate={rereadDefaultDate(invitation)}
          onClose={() => setRereading(false)}
        />
      )}
    </SectionCard>
  );
}

/**
 * "Bring in again from…": the date to read the kind from
 * (`connectors.rereadKind`). The pod bounds it by the kind's window and says
 * so when it refuses; what is already in the pod is matched, never duplicated.
 */
function RereadModal({
  connectionId,
  kind,
  defaultDate,
  onClose,
}: {
  connectionId: string;
  kind: string;
  defaultDate: string | null;
  onClose: () => void;
}) {
  const t = useT(SOURCE_CATALOGS);
  const utils = trpc.useUtils();
  const reread = trpc.connectors.rereadKind.useMutation();
  const [date, setDate] = useState(defaultDate ?? "");
  const since = startOfLocalDate(date);
  const kinds = resolveObjectNounPlural(kind).toLowerCase();

  return (
    <FormModal
      title={t("reread.title", { kinds })}
      submitLabel={t("reread.submit")}
      isPending={reread.isPending}
      canSubmit={since !== null}
      error={
        reread.error ? personError(reread.error, t("reread.failed")) : null
      }
      onClose={onClose}
      onSubmit={() => {
        if (!since) return;
        reread.mutate(
          { connectionId, kind, since },
          {
            onSuccess: () => {
              addToast({
                title: t("reread.done", { kinds, date: formatDate(since) }),
                color: "default",
              });
              void utils.connectors.syncStatus.invalidate();
              void utils.connectors.sourceFeed.invalidate({ connectionId });
              onClose();
            },
          }
        );
      }}
    >
      <p className="text-[12.5px] text-foreground/70">
        {t("reread.body", { kinds })}
      </p>
      <Input
        type="date"
        size="sm"
        radius="md"
        label={t("reread.date")}
        labelPlacement="outside"
        value={date}
        max={localDate(Date.now())}
        onValueChange={(v) => {
          setDate(v);
          reread.reset();
        }}
      />
    </FormModal>
  );
}

// ─── What came in ───────────────────────────────────────────────────

function feedRowTitle(row: FeedRowInput, t: T): string {
  if (row.landed?.title) return row.landed.title;
  if (row.outcome === "skipped") {
    const named = skippedItemLabel(row.item).title;
    if (named) return named;
  }
  if (row.outcome === "waiting" && row.waitingItems != null) {
    return t("feed.waitingItems", { n: row.waitingItems });
  }
  return t("feed.anItem");
}

function FeedSection({
  connectionId,
  kind,
  unchanged,
  waiting,
  selectedId,
  onSelect,
  skipReason,
  spaceName,
}: {
  connectionId: string;
  kind: string;
  /** Records its last run read again that changed nothing (`counts.unchanged`). */
  unchanged: number;
  /** What it found waits for review: an empty feed explains that. */
  waiting: boolean;
  selectedId: string | null;
  onSelect: (row: FeedRowInput) => void;
  skipReason: (reason: string) => SkipWhy;
  spaceName: (id: string | null) => string;
}) {
  const t = useT(SOURCE_CATALOGS);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const feed = trpc.connectors.sourceFeed.useInfiniteQuery(
    {
      connectionId,
      kind,
      limit: FEED_PAGE,
      ...(outcome ? { outcome } : {}),
    },
    {
      getNextPageParam: (last) => last.nextCursor ?? undefined,
      staleTime: 30_000,
      retry: false,
    }
  );
  const pages = feed.data?.pages ?? [];
  // The tab trusts each row's own kind (the pod stamps it per item).
  const rows: FeedRowInput[] = rowsOfKind(
    pages.flatMap((p) => p.rows),
    kind
  );
  const first = pages[0];
  const days = first
    ? Math.max(1, Math.round((Date.now() - Date.parse(first.since)) / DAY_MS))
    : 7;
  const summary = first?.kinds.find((k) => k.kind === kind) ?? null;
  const lastSkipped = summary
    ? lastRunSkippedLine(summary.skippedBy, skipReason, t)
    : null;
  // A failed NEXT page keeps the rows already read.
  const failedFirst = feed.isError && rows.length === 0;

  return (
    <div className="flex flex-col gap-3">
      <ListCard
        title={t("feed.title")}
        hint={t("feed.hint", { days })}
        loading={feed.isLoading}
        isError={failedFirst}
        onRetry={() => void feed.refetch()}
        errorMessage={t("feed.failed")}
        rowCount={rows.length}
        emptyMessage={
          outcome
            ? t("feed.emptyFiltered", { days })
            : waiting
              ? t("feed.emptyWaiting")
              : t("feed.empty", { days })
        }
        above={
          <>
            <ListToolbar
              className="mb-2"
              filters={
                <FilterChip
                  label={t("feed.outcome")}
                  options={OUTCOMES.map((o) => ({
                    id: o,
                    label: resolveStatusLabel(o),
                    tone: outcomeTone(o),
                  }))}
                  value={outcome}
                  onChange={(next) => setOutcome(next)}
                />
              }
            />
            {(lastSkipped !== null || unchanged > 0) && (
              <p className="mb-2 text-[12px] text-foreground/65">
                {[
                  ...(unchanged > 0
                    ? [t("feed.unchanged", { n: unchanged })]
                    : []),
                  ...(lastSkipped !== null ? [lastSkipped] : []),
                ].join(" · ")}
              </p>
            )}
          </>
        }
        pagination={{
          kind: "more",
          hasNext: !!feed.hasNextPage && !feed.isError,
          isFetchingNext: feed.isFetchingNextPage,
          onLoadMore: () => void feed.fetchNextPage(),
        }}
        footer={
          feed.isError && rows.length > 0 ? (
            <ResourceRowError
              message={t("feed.nextFailed")}
              onRetry={() => void feed.fetchNextPage()}
            />
          ) : null
        }
      >
        <div className="-mx-2 divide-y divide-foreground/[0.05]">
          {rows.map((row) => (
            <div
              key={`${row.via}-${row.id}`}
              className={
                row.id === selectedId ? "rounded-md bg-content2/60" : undefined
              }
            >
              <ResourceRow
                wrap
                primary={feedRowTitle(row, t)}
                secondary={
                  <FeedRowLine
                    row={row}
                    skipReason={skipReason}
                    spaceName={spaceName}
                  />
                }
                status={{
                  kind: outcomeTone(row.outcome),
                  label: resolveStatusLabel(row.outcome),
                }}
                onSelect={() => onSelect(row)}
              />
            </div>
          ))}
        </div>
      </ListCard>
    </div>
  );
}

/** Under a feed row's title: where it landed or why not, and when. */
function FeedRowLine({
  row,
  skipReason,
  spaceName,
}: {
  row: FeedRowInput;
  skipReason: (reason: string) => SkipWhy;
  spaceName: (id: string | null) => string;
}) {
  const t = useT(SOURCE_CATALOGS);
  const when = formatRelative(row.at);
  if (row.outcome === "skipped") {
    const label = skippedItemLabel(row.item);
    return (
      <span>
        {row.reason ? `${skipWhyWords(skipReason(row.reason), t)} · ` : ""}
        {label.from && `${t("feed.from", { sender: label.from })} · `}
        {when}
      </span>
    );
  }
  if (!row.landed) return <span>{when}</span>;
  const repeats = row.landed.repeats;
  return (
    <span>
      {t("feed.landedIn", {
        noun: resolveObjectNoun(row.landed.profileSlug ?? row.landed.type),
        space: spaceName(row.landed.workspaceId),
      })}
      {repeats
        ? ` · ${
            repeats.next
              ? t("feed.repeats", { date: formatDate(repeats.next) })
              : t("feed.repeatsNoNext")
          }`
        : ""}
      {row.via === "first_import" ? ` · ${t("trail.via.first_import")}` : ""}
      {row.extractedFrom ? ` · ${t("feed.extracted")}` : ""}
      {row.landed.gone ? ` · ${t("feed.gone")}` : ""}
      {` · ${when}`}
    </span>
  );
}
