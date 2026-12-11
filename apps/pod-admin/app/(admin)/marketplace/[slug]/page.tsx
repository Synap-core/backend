"use client";

/**
 * A catalog package's page: who it is, then a guided install, one step at a
 * time (design b6e873ea, founder-validated 10 Dec 2026, slice S1).
 *
 * This screen renders ONE package being added to this pod, so the person can
 * add it knowing what it gives and what it changes. Column + rail
 * (page grammar §2): the main column shows the current step, the rail every
 * step the package needs (`installSteps`), each done step folded into its
 * answer. Steps: What you get → Where it applies (folded to its answer when
 * the package declares one) → [One thing to set up first, only when the pod
 * refused for a setup need] → Review and add → Ready. One filled button per
 * step.
 *
 * Review is the ONE list of what the install will do (`reviewLines`), read
 * off `marketplace.preflight`, which writes nothing; the page checks the pod
 * as it opens, so the first step already says what the package adds. On the
 * result, read what the pod reported (`describeInstall`), never the absence
 * of an error. A failed read, an empty one and a load are three states.
 *
 * There is no install count and no "Verified" badge: the first is bumped by
 * an unauthenticated endpoint and the second certifies a DNS record, so
 * neither is evidence of anything.
 *
 * Where it comes from decides what Install means (enforced by the pod; this
 * page reflects it): a showcase source's package opens the publisher's site
 * and is never fetched; a blocked source says why; a package from a trusted
 * source names the code and network reach it brings and asks for an explicit
 * confirm of each before it can be added.
 */

import { Button, Checkbox, Input, Select, SelectItem } from "@heroui/react";
import { ArrowLeft, CheckCircle2, CircleAlert, Clock } from "lucide-react";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { resolveServiceName } from "@synap-core/types/service-marks";
import { trpc } from "../../../../lib/trpc";
import { navHref } from "../../../../lib/console-nav";
import { readableError } from "../../../../lib/format";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import { publisherExit } from "../../../../lib/open-in";
import { ExitLink } from "../../../../lib/exit-link";
import {
  readableDescription,
  type PackageDefinition,
} from "../../../../lib/marketplace";
import { SectionCard } from "../../components/section-card";
import { PageFallback, PageShell } from "../../components/page-header";
import { ResourceRowError } from "../../components/resource-row";
import { ErrorNote, errorDetail } from "../../../_lib/copy-button";
import { ObjectPage } from "../../../_lib/object/object-page";
import {
  ProviderConnectSection,
  useProviderConnect,
} from "../../../_lib/connect/provider-connect";
import {
  CAPABILITY_READ_OPTIONS,
  CATALOG_INPUT,
  capabilityPageHref,
} from "../../tools/_lib/tools-model";
import {
  catalogDetailHref,
  catalogKindLabel,
  describeInstall,
  installBlockedHint,
  type InstallSummary,
} from "../_lib/catalog-model";
import { en, fr } from "../_lib/install-copy";
import {
  firstSessionOf,
  installSteps,
  nextStep,
  readyNextOf,
  reviewHeadline,
  reviewLines,
  setupNeedOf,
  type InstallT,
  type InstalledCard,
  type ReviewLine,
  type SetupNeed,
  type StepKey,
} from "../_lib/install-flow-model";
import {
  confirmItems,
  installMode,
  type ConfirmKey,
} from "../_lib/sources-model";
import { StepPosition, StepRail, type RailStep } from "../_lib/step-rail";
import { TrustChip } from "../_lib/sources-tab";
import { InstalledState, UpdatePromise } from "../updates/_lib/installed-state";
import type {
  CatalogDetail,
  CatalogEntry,
  InstallOutcome,
  MarketPreflight,
} from "../_lib/types";

const CATALOGS = { en, fr };

type CatalogKind = CatalogEntry["kind"];

interface Target {
  kind: CatalogKind;
  slug: string;
  source?: string;
}

const FOCUS_RING =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";

const LINK_BUTTON = `inline-flex w-fit items-center rounded-medium bg-primary px-3 py-1.5 text-[12.5px] font-medium text-primary-foreground hover:opacity-90 ${FOCUS_RING}`;
const QUIET_LINK = `rounded-sm text-[12.5px] text-primary hover:underline ${FOCUS_RING}`;

/** Next hands a dynamic segment back still encoded on some paths (`a%2Fb`). */
function decodeSegment(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export default function CatalogEntryPage() {
  // `useSearchParams` needs a Suspense boundary for the static build.
  return (
    <Suspense fallback={<PageFallback />}>
      <CatalogEntryRoute />
    </Suspense>
  );
}

function CatalogEntryRoute() {
  const params = useParams<{ slug: string }>();
  const search = useSearchParams();
  const slug = decodeSegment(params?.slug ?? "");
  const kindParam = search.get("kind") as CatalogKind | null;
  const source = search.get("source") ?? undefined;

  // A link that names no kind (an older bookmark) is resolved by slug: one
  // match opens it, several are offered — never a silent pick.
  const bySlug = trpc.marketplace.list.useQuery(
    { query: slug, limit: 100 },
    { enabled: !kindParam && !!slug, retry: false }
  );
  if (!kindParam) {
    if (bySlug.isLoading) return <PageFallback />;
    const matches = (bySlug.data?.entries ?? []).filter((e) => e.slug === slug);
    if (bySlug.error || matches.length === 0) {
      return (
        <Failure
          message={
            bySlug.error
              ? "The pod couldn't read its catalog."
              : `"${slug}" is not in this pod's catalog.`
          }
          detail={bySlug.error ? errorDetail(bySlug.error) : undefined}
          onRetry={bySlug.error ? () => void bySlug.refetch() : undefined}
        />
      );
    }
    if (matches.length > 1) return <Choose matches={matches} />;
    return <Detail target={matches[0]!} />;
  }
  return <Detail target={{ kind: kindParam, slug, source }} />;
}

function Detail({ target }: { target: Target }) {
  const entry = trpc.marketplace.get.useQuery(
    { kind: target.kind, slug: target.slug, source: target.source },
    { retry: false, staleTime: 60_000 }
  );

  if (entry.isLoading) return <PageFallback />;
  if (entry.error || !entry.data) {
    return (
      <Failure
        message={
          readableError(entry.error?.message) ??
          "This catalog entry is unavailable right now."
        }
        detail={entry.error ? errorDetail(entry.error) : undefined}
        onRetry={() => void entry.refetch()}
      />
    );
  }
  const pkg = entry.data;
  const mode = installMode(pkg);
  if (mode.kind === "install") {
    return <GuidedInstall target={target} pkg={pkg} />;
  }
  // A showcase listing or a blocked source: one step, no rail.
  return (
    <PageShell className="flex flex-col gap-4">
      <ObjectPage header={packageHeader(pkg)} advanced={{ ids: idsOf(pkg) }}>
        <Provenance pkg={pkg} />
        {mode.kind === "open_site" ? (
          <PublisherSite pkg={pkg} url={mode.url} />
        ) : (
          <SectionCard title="Install">
            <div className="flex items-start gap-2.5">
              <CircleAlert
                size={15}
                className="mt-0.5 shrink-0 text-status-down"
              />
              <p className="text-[12.5px] leading-relaxed text-foreground/75">
                {mode.reason}
              </p>
            </div>
          </SectionCard>
        )}
      </ObjectPage>
    </PageShell>
  );
}

/** The package's identity: its kind, name and promise. */
function packageHeader(pkg: CatalogDetail) {
  return {
    kind: pkg.objectKind,
    noun: catalogKindLabel(pkg.objectKind),
    title: pkg.name,
    summary: promiseOf(pkg),
    status: pkg.installed
      ? { kind: "healthy" as const, label: "Installed" }
      : null,
    breadcrumb: [
      { label: "Marketplace", href: navHref("marketplace") },
      { label: pkg.name },
    ],
  };
}

/** A template's declared promise (`meta.start.promise`), else its description. */
function promiseOf(pkg: CatalogDetail): string | null {
  const start = (
    pkg.definition as { meta?: { start?: { promise?: unknown } } } | null
  )?.meta?.start;
  const promise =
    typeof start?.promise === "string" ? start.promise.trim() : "";
  return promise || readableDescription(pkg.description);
}

function idsOf(pkg: CatalogDetail) {
  return [
    { label: "Package id", value: pkg.id },
    ...(pkg.version ? [{ label: "Version", value: pkg.version }] : []),
    { label: "Source id", value: pkg.source },
    ...(pkg.vendor ? [{ label: "Vendor id", value: pkg.vendor }] : []),
  ];
}

/** The slugs a package also installs (`dependencies[]`), in its own order. */
function dependenciesOf(pkg: CatalogDetail): string[] {
  const definition = pkg.definition as PackageDefinition | null;
  return Array.isArray(definition?.dependencies)
    ? definition.dependencies
        .map((d) => d?.slug)
        .filter((s): s is string => typeof s === "string")
    : [];
}

interface Done {
  summary: InstallSummary;
  /** The capability's key, read off the result, to find the tool just added. */
  toolKey: string | null;
}

function toolKeyOf(outcome: InstallOutcome): string | null {
  if (outcome.status === "proposed") return null;
  const result = outcome.result as { kind?: unknown; key?: unknown };
  return result.kind === "capability" && typeof result.key === "string"
    ? result.key
    : null;
}

/**
 * The guided install. The pod's preview is read as the page opens (it writes
 * nothing) and again whenever the space changes, so every step describes the
 * install as it would run now.
 */
function GuidedInstall({
  target,
  pkg,
}: {
  target: Target;
  pkg: CatalogDetail;
}) {
  const t = useT(CATALOGS);
  const locale = useConsoleLocale();
  const utils = trpc.useUtils();
  const [reinstall, setReinstall] = useState(false);
  const [at, setAt] = useState<StepKey>("what");
  const [space, setSpace] = useState<{ id: string; name: string } | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [accepted, setAccepted] = useState<
    Partial<Record<ConfirmKey, boolean>>
  >({});
  const [setup, setSetup] = useState<SetupNeed | null>(null);
  const [failure, setFailure] = useState<{
    message: string;
    detail: string;
  } | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const install = trpc.marketplace.install.useMutation();

  // The row's own source, so preview and install name the exact row read.
  const exact = { kind: target.kind, slug: target.slug, source: pkg.source };
  const flowOpen = !pkg.installed || reinstall || done !== null;
  const preflight = trpc.marketplace.preflight.useQuery(
    { ...exact, workspaceId: space?.id },
    {
      enabled: flowOpen,
      retry: false,
      staleTime: 0,
      // A space picked re-reads the preview; the step on screen keeps the
      // last one (Add waits on the re-read) instead of blanking.
      placeholderData: (prev) => prev,
    }
  );

  const lines = preflight.data
    ? reviewLines(t, preflight.data, {
        dependencies: dependenciesOf(pkg),
        locale,
      })
    : [];
  const need = preflight.data?.workspace ?? null;
  const steps = installSteps(t, {
    at,
    need,
    spaceName: space?.name ?? null,
    setup: setup !== null,
    headline: reviewHeadline(lines),
  });

  async function runInstall() {
    setFailure(null);
    const params = Object.fromEntries(
      Object.entries(values).filter(([, v]) => v.trim() !== "")
    );
    try {
      const outcome = await install.mutateAsync({
        ...exact,
        workspaceId: space?.id,
        params: Object.keys(params).length > 0 ? params : undefined,
        acknowledge: accepted,
      });
      setSetup(null);
      setDone({
        summary: describeInstall(outcome),
        toolKey: toolKeyOf(outcome),
      });
      setAt("ready");
      // What an install can change: the package's own "Installed", the
      // Installed/Tools tabs, and the spaces a template creates.
      void Promise.all([
        utils.marketplace.get.invalidate(),
        utils.capabilities.invalidate(),
        utils.workspaces.invalidate(),
      ]);
    } catch (err) {
      // Something only a person can set up is a step with its fix, never a
      // raw refusal; anything else stays on Review, saying nothing changed.
      const refusal = setupNeedOf(err);
      if (refusal) {
        setSetup(refusal);
        setAt("setup");
        return;
      }
      setFailure({
        message: readableError(errorDetail(err)) ?? t("review.failed"),
        detail: errorDetail(err),
      });
    }
  }

  const railSteps: RailStep[] = steps.map((s) => ({
    key: s.key,
    label: stepLabel(t, s.key),
    state: s.state,
    answer: s.answer,
    onChange: s.canChange ? () => setAt("where") : undefined,
  }));
  const position = steps.findIndex(
    (s) => s.state === "current" || s.state === "attention"
  );

  // Already on the pod, and the person has not asked to add it again: how
  // its copy stands, the door to it, and a quiet way to run the install again.
  if (!flowOpen) {
    return (
      <PageShell className="flex flex-col gap-4">
        <ObjectPage header={packageHeader(pkg)} advanced={{ ids: idsOf(pkg) }}>
          <Provenance pkg={pkg} />
          <InstalledState slug={target.slug} />
          <div className="flex flex-wrap items-center gap-3">
            {(pkg.objectKind === "capability" ||
              pkg.objectKind === "skill") && (
              <Link href={navHref("tools")} className={QUIET_LINK}>
                {t("ready.allTools")}
              </Link>
            )}
            <Button
              size="sm"
              radius="md"
              variant="flat"
              onPress={() => setReinstall(true)}
            >
              {t("setup.again")}
            </Button>
          </div>
        </ObjectPage>
      </PageShell>
    );
  }

  return (
    <PageShell width="wide" className="flex flex-col gap-4">
      <ObjectPage
        header={packageHeader(pkg)}
        advanced={{ ids: idsOf(pkg) }}
        railLabel={t("rail.label")}
        rail={
          <StepRail
            steps={railSteps}
            words={{
              title: t("rail.adding", { name: pkg.name }),
              change: t("rail.change"),
              done: t("rail.done"),
              attention: t("rail.attention"),
              reassure: at === "ready" ? null : t("rail.reassure"),
            }}
          />
        }
      >
        <section
          aria-labelledby="install-step"
          className="flex flex-col gap-4"
          data-install-step={at}
        >
          {position >= 0 && (
            <StepPosition
              text={t("rail.position", {
                n: position + 1,
                total: steps.length,
                label: stepLabel(t, steps[position]!.key),
              })}
            />
          )}
          <h2
            id="install-step"
            className="text-[16px] font-medium tracking-tight text-foreground"
          >
            {stepLabel(t, at)}
          </h2>

          {at === "what" && (
            <WhatStep
              t={t}
              pkg={pkg}
              preflight={preflight}
              lines={lines}
              onNext={() => setAt(nextStep("what", need))}
            />
          )}

          {at === "where" && preflight.data && (
            <WhereStep
              t={t}
              need={preflight.data.workspace}
              value={space}
              onChange={setSpace}
              onNext={() => setAt("review")}
            />
          )}

          {at === "setup" && setup && (
            <SetupStep
              t={t}
              need={setup}
              busy={install.isPending}
              onFields={() => setAt("review")}
              onAgain={() => void runInstall()}
            />
          )}

          {at === "review" && (
            <ReviewStep
              t={t}
              pkg={pkg}
              preflight={preflight}
              lines={lines}
              values={values}
              onValue={(name, v) =>
                setValues((prev) => ({ ...prev, [name]: v }))
              }
              accepted={accepted}
              onAccept={(key, v) =>
                setAccepted((prev) => ({ ...prev, [key]: v }))
              }
              failure={failure}
              installing={install.isPending}
              onInstall={() => void runInstall()}
            />
          )}

          {at === "ready" && done && <ReadyStep t={t} pkg={pkg} done={done} />}
        </section>
      </ObjectPage>
    </PageShell>
  );
}

const STEP_LABEL = {
  what: "step.what",
  where: "step.where",
  setup: "step.setup",
  review: "step.review",
  ready: "step.ready",
} as const satisfies Record<StepKey, keyof typeof en>;

function stepLabel(t: InstallT, key: StepKey): string {
  return t(STEP_LABEL[key]);
}

/**
 * The parts of the preview read the steps use. Spelled out: `ReturnType` of
 * the generic `useQuery` loses the procedure's output (its `data` reads `{}`).
 */
interface PreflightRead {
  data: MarketPreflight | undefined;
  isLoading: boolean;
  isFetching: boolean;
  error: unknown;
  refetch: () => unknown;
}

/** The pod's preview, read: loading and failed are their own states. */
function PreviewState({
  t,
  preflight,
}: {
  t: InstallT;
  preflight: PreflightRead;
}) {
  if (preflight.isLoading) {
    return (
      <div
        role="status"
        aria-label={t("what.checking")}
        className="flex flex-col gap-2"
      >
        <div className="h-4 w-2/3 rounded bg-foreground/[0.06] shimmer-pulse" />
        <div className="h-4 w-1/2 rounded bg-foreground/[0.06] shimmer-pulse" />
      </div>
    );
  }
  return (
    <ResourceRowError
      message={
        readableError(errorDetail(preflight.error)) ?? t("what.noPreview")
      }
      onRetry={() => void preflight.refetch()}
    />
  );
}

function WhatStep({
  t,
  pkg,
  preflight,
  lines,
  onNext,
}: {
  t: InstallT;
  pkg: CatalogDetail;
  preflight: PreflightRead;
  lines: ReviewLine[];
  onNext: () => void;
}) {
  if (!preflight.data) return <PreviewState t={t} preflight={preflight} />;
  // What it gives: what it adds, said once (the full list is in Review).
  const gives = lines.filter(
    (l) => l.key.startsWith("adds:") || l.key === "report:create"
  );
  return (
    <div className="flex flex-col gap-4">
      <Provenance pkg={pkg} />
      {gives.length > 0 && <ReviewList t={t} lines={gives} />}
      <UpdatePromise />
      <Button
        size="sm"
        radius="md"
        color="primary"
        className="w-fit"
        onPress={onNext}
      >
        {t("what.continue", { name: pkg.name })}
      </Button>
    </div>
  );
}

/**
 * Where an install lands. `required` kinds go INTO a space the person picks;
 * `optional` ones are pod-wide unless one is picked (reached only through the
 * rail's "Change"). The preview is re-read for the space chosen.
 */
function WhereStep({
  t,
  need,
  value,
  onChange,
  onNext,
}: {
  t: InstallT;
  need: MarketPreflight["workspace"];
  value: { id: string; name: string } | null;
  onChange: (space: { id: string; name: string } | null) => void;
  onNext: () => void;
}) {
  const spaces = trpc.workspaces.list.useQuery(undefined, { retry: false });
  const POD_WIDE = "__pod__";
  return (
    <div className="flex flex-col gap-3">
      {need === "required" && (
        <p className="text-[12.5px] text-foreground/70">{t("where.ask")}</p>
      )}
      <Select
        label={t("where.label")}
        size="sm"
        radius="md"
        variant="bordered"
        className="max-w-md"
        placeholder={
          spaces.isLoading ? t("where.loading") : t("where.placeholder")
        }
        isDisabled={spaces.isLoading}
        selectedKeys={
          value ? [value.id] : need === "optional" ? [POD_WIDE] : []
        }
        onSelectionChange={(keys) => {
          const picked = Array.from(keys as Set<string>)[0];
          if (!picked) return;
          if (picked === POD_WIDE) return onChange(null);
          const row = (spaces.data ?? []).find((s) => s.id === picked);
          if (row) onChange({ id: row.id, name: row.name });
        }}
        errorMessage={spaces.error ? t("where.failed") : undefined}
        isInvalid={!!spaces.error}
      >
        {[
          ...(need === "optional"
            ? [<SelectItem key={POD_WIDE}>{t("where.podWide")}</SelectItem>]
            : []),
          ...(spaces.data ?? []).map((s) => (
            <SelectItem key={s.id}>{s.name}</SelectItem>
          )),
        ]}
      </Select>
      {spaces.error && (
        <ResourceRowError
          message={t("where.failed")}
          onRetry={() => void spaces.refetch()}
        />
      )}
      <Button
        size="sm"
        radius="md"
        color="primary"
        className="w-fit"
        isDisabled={need === "required" && !value}
        onPress={onNext}
      >
        {t("where.continue")}
      </Button>
    </div>
  );
}

/** The ONE review list: each line, its names one disclosure away. */
function ReviewList({ t, lines }: { t: InstallT; lines: ReviewLine[] }) {
  return (
    <ul className="flex flex-col gap-2" data-review-list>
      {lines.map((line) => {
        const tone =
          line.tone === "down"
            ? "text-status-down"
            : line.tone === "stale"
              ? "text-status-stale"
              : "text-foreground";
        return (
          <li key={line.key} className="flex flex-col gap-1">
            <span className={`text-[13px] ${tone}`}>{line.text}</span>
            {line.items.length > 0 &&
              (line.tone === "down" ? (
                <ul className="flex flex-col gap-0.5 break-words pl-3 text-[12px] text-foreground/70">
                  {line.items.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              ) : (
                <details className="group pl-3">
                  <summary
                    className={`w-fit cursor-pointer rounded-sm text-[12px] text-primary ${FOCUS_RING}`}
                  >
                    {t("review.seeThem")}
                  </summary>
                  <ul className="mt-1 flex flex-col gap-0.5 break-words text-[12px] text-foreground/70">
                    {line.items.map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                </details>
              ))}
          </li>
        );
      })}
    </ul>
  );
}

function ReviewStep({
  t,
  pkg,
  preflight,
  lines,
  values,
  onValue,
  accepted,
  onAccept,
  failure,
  installing,
  onInstall,
}: {
  t: InstallT;
  pkg: CatalogDetail;
  preflight: PreflightRead;
  lines: ReviewLine[];
  values: Record<string, string>;
  onValue: (name: string, value: string) => void;
  accepted: Partial<Record<ConfirmKey, boolean>>;
  onAccept: (key: ConfirmKey, value: boolean) => void;
  failure: { message: string; detail: string } | null;
  installing: boolean;
  onInstall: () => void;
}) {
  const plan = preflight.data;
  if (!plan) return <PreviewState t={t} preflight={preflight} />;
  const missing = plan.params.filter(
    (p) => p.required && !p.hasDefault && !values[p.name]?.trim()
  );
  const confirms = confirmItems(plan);
  const unconfirmed = confirms.some((c) => accepted[c.key] !== true);
  const blockedHint = installBlockedHint(t, {
    ok: plan.ok,
    missing: missing.map((p) => p.label ?? p.name),
    unconfirmed,
  });
  const refreshing = preflight.isFetching;

  return (
    <div className="flex flex-col gap-4">
      <ReviewList t={t} lines={lines} />

      {plan.params.length > 0 && (
        <div className="flex flex-col gap-2">
          <h3 className="text-[13px] font-medium text-foreground">
            {t("review.details")}
          </h3>
          {plan.params.map((p) => (
            <Input
              key={p.name}
              size="sm"
              radius="md"
              variant="bordered"
              label={p.label ?? p.name}
              description={p.description ?? undefined}
              isRequired={p.required && !p.hasDefault}
              type={p.secret ? "password" : "text"}
              autoComplete="off"
              value={values[p.name] ?? ""}
              onValueChange={(v) => onValue(p.name, v)}
              isDisabled={installing}
              className="max-w-md"
            />
          ))}
        </div>
      )}

      {confirms.length > 0 && (
        <div className="flex flex-col gap-2 rounded-lg bg-status-stale/10 p-3">
          <h3 className="text-[13px] font-medium text-foreground">
            {t("review.before", { source: plan.sourceName })}
          </h3>
          {confirms.map((c) => (
            <Checkbox
              key={c.key}
              size="sm"
              isSelected={accepted[c.key] === true}
              isDisabled={installing}
              onValueChange={(v) => onAccept(c.key, v)}
            >
              <span className="text-[12.5px] text-foreground/80">
                {c.label}
              </span>
            </Checkbox>
          ))}
        </div>
      )}

      {failure && (
        <ErrorNote message={failure.message} detail={failure.detail} />
      )}

      <div className="flex flex-wrap items-center gap-2 border-t border-foreground/[0.07] pt-3">
        <Button
          size="sm"
          radius="md"
          color="primary"
          isDisabled={installing || refreshing || blockedHint !== null}
          isLoading={installing}
          onPress={onInstall}
        >
          {installing
            ? t("review.adding")
            : failure
              ? t("review.retry")
              : t("review.add", { name: pkg.name })}
        </Button>
        {blockedHint && !installing && (
          <p className="w-full text-[12px] text-foreground/65 sm:w-auto">
            {blockedHint}
          </p>
        )}
      </div>
    </div>
  );
}

/**
 * The pod refused for something only a person can set up: say what, offer
 * its fix in place, keep every choice made. A missing account is connected
 * here with the same section a tool's page and an install request use.
 */
function SetupStep({
  t,
  need,
  busy,
  onFields,
  onAgain,
}: {
  t: InstallT;
  need: SetupNeed;
  busy: boolean;
  onFields: () => void;
  onAgain: () => void;
}) {
  const provider = need.kind === "connection" ? need.provider : null;
  const connect = useProviderConnect(provider);
  return (
    <div className="flex flex-col gap-3 rounded-lg bg-status-stale/10 p-4">
      {need.kind === "fields" ? (
        <>
          <p className="text-[13px] text-foreground">
            {t("setup.field", { fields: need.fields.join(", ") })}
          </p>
          <Button
            size="sm"
            radius="md"
            color="primary"
            className="w-fit"
            onPress={onFields}
          >
            {t("setup.fieldAction")}
          </Button>
        </>
      ) : (
        <>
          <p className="text-[13px] text-foreground">
            {provider
              ? t("setup.connect", { service: resolveServiceName(provider) })
              : t("setup.connectAny")}
          </p>
          {connect && <ProviderConnectSection connect={connect} withAction />}
          <Button
            size="sm"
            radius="md"
            variant="flat"
            className="w-fit"
            isLoading={busy}
            onPress={onAgain}
          >
            {t("setup.again")}
          </Button>
        </>
      )}
      <p className="text-[12px] text-foreground/65">{t("setup.kept")}</p>
    </div>
  );
}

function ReadyStep({
  t,
  pkg,
  done,
}: {
  t: InstallT;
  pkg: CatalogDetail;
  done: Done;
}) {
  const { summary } = done;
  const pending = summary.tone === "stale";
  const firstSession = firstSessionOf(pkg.definition);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-start gap-2.5">
        {summary.proposalId || pending ? (
          <Clock size={15} className="mt-0.5 shrink-0 text-status-stale" />
        ) : (
          <CheckCircle2
            size={15}
            className="mt-0.5 shrink-0 text-status-healthy"
          />
        )}
        <p className="text-[13px] leading-relaxed text-foreground/80">
          {summary.proposalId
            ? t("ready.proposed")
            : pending
              ? summary.sentence
              : t("ready.installed", { name: pkg.name })}
        </p>
      </div>
      {summary.proposalId ? (
        <Link
          href={navHref("review", { focus: summary.proposalId })}
          className={LINK_BUTTON}
        >
          {t("ready.openReview")}
        </Link>
      ) : summary.workspaceId ? (
        <>
          <Link
            href={`/workspaces/${summary.workspaceId}`}
            className={LINK_BUTTON}
          >
            {t("ready.openSpace")}
          </Link>
          {firstSession && (
            <p className="text-[12.5px] text-foreground/70">
              {t("ready.firstSession", { title: firstSession.title })}
            </p>
          )}
        </>
      ) : done.toolKey ? (
        <ReadyTool t={t} toolKey={done.toolKey} />
      ) : pkg.objectKind === "capability" || pkg.objectKind === "skill" ? (
        <Link href={navHref("tools")} className={LINK_BUTTON}>
          {t("ready.allTools")}
        </Link>
      ) : null}
    </div>
  );
}

/**
 * A tool just added: connect its account when it needs one not connected
 * yet (the connect lives on the tool's page), else open it. The card is the
 * one `capabilities.catalog` read the Tools page draws.
 */
function ReadyTool({ t, toolKey }: { t: InstallT; toolKey: string }) {
  const catalog = trpc.capabilities.catalog.useQuery(CATALOG_INPUT, {
    ...CAPABILITY_READ_OPTIONS,
    retry: false,
  });
  if (catalog.isLoading) {
    return (
      <div className="h-8 w-40 rounded-medium bg-foreground/[0.06] shimmer-pulse" />
    );
  }
  if (catalog.error) {
    return (
      <div className="flex flex-col gap-2">
        <ResourceRowError
          message={t("ready.toolFailed")}
          onRetry={() => void catalog.refetch()}
        />
        <Link href={navHref("tools")} className={QUIET_LINK}>
          {t("ready.allTools")}
        </Link>
      </div>
    );
  }
  const next = readyNextOf(
    (catalog.data ?? []) as readonly InstalledCard[],
    toolKey
  );
  if (!next) {
    return (
      <Link href={navHref("tools")} className={LINK_BUTTON}>
        {t("ready.allTools")}
      </Link>
    );
  }
  const service =
    next.kind === "connect" ? resolveServiceName(next.provider) : "";
  return (
    <div className="flex flex-col gap-2">
      {next.kind === "connect" && (
        <p className="text-[12.5px] text-foreground/70">
          {t("ready.connectWhy", { service })}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Link href={capabilityPageHref(next.id)} className={LINK_BUTTON}>
          {next.kind === "connect"
            ? t("ready.connect", { service })
            : t("ready.open", { name: next.name })}
        </Link>
        <Link href={navHref("tools")} className={QUIET_LINK}>
          {t("ready.allTools")}
        </Link>
      </div>
    </div>
  );
}

/**
 * A showcase listing: Install is the publisher's own page, in a new tab —
 * never a fetch, never an install on this pod.
 */
function PublisherSite({
  pkg,
  url,
}: {
  pkg: CatalogDetail;
  url: string | null;
}) {
  const exit = publisherExit(url);
  return (
    <SectionCard title="Install">
      <div className="flex flex-col gap-3">
        <p className="text-[12.5px] leading-relaxed text-foreground/75">
          {pkg.sourceName} is listed for show only: this package installs from
          the publisher&apos;s site, and nothing from it runs on this pod.
        </p>
        {exit ? (
          <ExitLink exit={exit} label="Open the publisher's site" />
        ) : (
          <p className="text-[12px] text-foreground/65">
            The publisher gave no install page.
          </p>
        )}
      </div>
    </SectionCard>
  );
}

/**
 * Where the entry came from, in words, with its trust mark. The catalog
 * stores publisher ids, not names, so the vendor id and the source id live in
 * Advanced rather than being dressed up as an identity here.
 */
function Provenance({ pkg }: { pkg: CatalogDetail }) {
  const t = useT(CATALOGS);
  return (
    <div className="flex flex-wrap items-center gap-2 text-[12px] text-foreground/65">
      <span>
        {pkg.official
          ? t("review.provenance.official", { source: pkg.sourceName })
          : t("review.provenance.added", { source: pkg.sourceName })}
      </span>
      <TrustChip trust={pkg.trust} />
    </div>
  );
}

function Choose({ matches }: { matches: CatalogEntry[] }) {
  return (
    <PageShell className="flex flex-col gap-4">
      <BackLink />
      <SectionCard title="More than one entry has this name">
        <ul className="flex flex-col gap-1.5">
          {matches.map((m) => (
            <li key={`${m.source}|${m.kind}`}>
              <Link
                href={catalogDetailHref(m)}
                prefetch={false}
                className={`rounded-sm text-[12.5px] font-medium text-primary hover:underline ${FOCUS_RING}`}
              >
                {m.name} — {catalogKindLabel(m.objectKind)} from {m.sourceName}
              </Link>
            </li>
          ))}
        </ul>
      </SectionCard>
    </PageShell>
  );
}

function Failure({
  message,
  detail,
  onRetry,
}: {
  message: string;
  detail?: string;
  onRetry?: () => void;
}) {
  return (
    <PageShell className="flex flex-col gap-4">
      <BackLink />
      <ErrorNote message={message} detail={detail} />
      {onRetry && (
        <Button
          size="sm"
          radius="md"
          variant="flat"
          className="w-fit"
          onPress={onRetry}
        >
          Retry
        </Button>
      )}
    </PageShell>
  );
}

function BackLink() {
  return (
    <Link
      href={navHref("marketplace")}
      className={`inline-flex w-fit items-center gap-1.5 rounded-sm text-[12px] text-foreground/65 hover:text-foreground ${FOCUS_RING}`}
    >
      <ArrowLeft size={13} /> Marketplace
    </Link>
  );
}
