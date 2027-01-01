"use client";

/**
 * A catalog package: who it is, then a guided install, one step at a
 * time (design b6e873ea, founder-validated 10 Dec 2026; S2 after the
 * founder's dogfood of 13 Dec 2026: fewer steps, the truth about the
 * connection).
 *
 * This screen renders ONE package being added to this pod, so the person can
 * add it knowing what it gives, what it changes and whether it will work.
 * Column + rail (page grammar §2): the main column shows the current step,
 * the rail every step the package needs (`installSteps`), each done step
 * folded into its answer. Typically two steps: Add (what it gives, the ONE
 * review list, the connect inline when the tool signs in to a service:
 * connect first, install last; then Install) → Ready. Inserted only when
 * needed: Where it applies (first, when the package needs a space picked)
 * and One thing to set up first (when the preview names one or the pod
 * refused for one). One filled button per step.
 *
 * The review list is the ONE list of what the install will do
 * (`reviewLines`), read off `marketplace.preflight`, which writes nothing.
 * On the result, read what the pod reported (`describeInstall`), never the
 * absence of an error; for a tool, Ready says the truth about its connection
 * (`installTruthOf`, from the install result's `connection` and the live
 * connect): it never reads as working unless the account is connected or the
 * tool needs none. A failed read, an empty one and a load are three states.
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
 *
 * Two frames draw it (`frame`): the package's page (`[slug]/page.tsx`, in
 * the page shell with its trail) and the Marketplace modal
 * (`marketplace-modal.tsx`, founder 20 Dec 2026: no shell, no trail, the
 * modal's own back and close; Ready gains a Done that closes it). A tool
 * that goes on a computer is placed on one as part of the install: Ready
 * carries the one computer install (`InstallOnComputer`, decision 8023c577;
 * founder ruling 2 of 20 Dec 2026), in both frames.
 */

import { Button, Checkbox, Input, Select, SelectItem } from "@heroui/react";
import { ArrowLeft, CheckCircle2, CircleAlert, Clock } from "lucide-react";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import {
  resolveServiceFamily,
  resolveServiceName,
} from "@synap-core/types/service-marks";
import { usePathname } from "next/navigation";
import { ConnectionsOf } from "../../../_lib/connections";
import { resolveToolLabel } from "@synap-core/types/vocabulary";
import {
  capabilityPresentationOf,
  type CapabilityFirstRun,
} from "@synap-core/types/capability-manifest";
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
import { useConsoleRole } from "../../components/side-nav-role";
import {
  PageFallback,
  PageShell,
  PageSkeleton,
} from "../../components/page-header";
import { ResourceRowError } from "../../components/resource-row";
import { ErrorNote, errorDetail } from "../../../_lib/copy-button";
import { ObjectPage } from "../../../_lib/object/object-page";
import {
  ProviderConnectSection,
  useProviderConnect,
  type ProviderConnect,
} from "../../../_lib/connect/provider-connect";
import {
  CAPABILITY_READ_OPTIONS,
  CATALOG_INPUT,
  capabilityPageHref,
} from "../../tools/_lib/tools-model";
import {
  catalogDetailHref,
  catalogKindLabel,
  countNoun,
  describeInstall,
  installBlockedHint,
  type InstallConnection,
  type InstallSummary,
} from "./catalog-model";
import { GuidesLeftOff } from "./guides-left-off";
import { en, fr } from "./install-copy";
import {
  addActionOf,
  cardStateOf,
  connectPlanOf,
  firstRunArgs,
  firstSessionOf,
  firstStep,
  installedCardOf,
  installSteps,
  installTruthOf,
  nextStep,
  reviewHeadline,
  reviewLines,
  setupNeedFromPreview,
  setupNeedOf,
  tryAnswerOf,
  wayLines,
  wayName,
  whereLine,
  type InstallT,
  type InstallTruth,
  type InstalledCard,
  type ReviewLine,
  type SetupNeed,
  type StepKey,
  type TryAnswer,
} from "./install-flow-model";
import { confirmItems, installMode, type ConfirmKey } from "./sources-model";
import { StepPosition, StepRail, type RailStep } from "./step-rail";
import { TrustChip } from "./sources-tab";
import { InstalledState, UpdatePromise } from "../updates/_lib/installed-state";
import { InstallOnComputer } from "../../../_lib/tool-install/tool-installer";
import type {
  CatalogDetail,
  CatalogEntry,
  InstallOutcome,
  MarketPreflight,
} from "./types";
import { CopyButton } from "../../../_lib/copy-button";

const CATALOGS = { en, fr };

export type CatalogKind = CatalogEntry["kind"];

export interface Target {
  kind: CatalogKind;
  slug: string;
  source?: string;
}

/** Where the package is drawn: its page, or the Marketplace modal. */
export type DetailFrame = "page" | "modal";

/** What the frame hears from the install, and gives it. */
export interface DetailHost {
  frame?: DetailFrame;
  /** The pod installed it (never called for an install sent for review). */
  onInstalled?: (outcome: InstallOutcome) => void;
  /** Ready's Done (the modal closes). Omitted: no Done. */
  onDone?: () => void;
}

/**
 * The frame around the package: the page shell, or nothing in the modal
 * (it brings its own scroll, width and padding).
 */
function Frame({
  frame,
  wide = false,
  children,
}: {
  frame: DetailFrame;
  wide?: boolean;
  children: ReactNode;
}) {
  if (frame === "modal")
    return <div className="flex flex-col gap-4">{children}</div>;
  return (
    <PageShell
      width={wide ? "wide" : "console"}
      className="flex flex-col gap-4"
    >
      {children}
    </PageShell>
  );
}

const FOCUS_RING =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";

const LINK_BUTTON = `inline-flex w-fit items-center rounded-medium bg-primary px-3 py-1.5 type-meta font-medium text-primary-foreground hover:opacity-90 ${FOCUS_RING}`;
const QUIET_LINK = `rounded-sm type-meta text-primary hover:underline ${FOCUS_RING}`;

export function Detail({
  target,
  frame = "page",
  onInstalled,
  onDone,
}: { target: Target } & DetailHost) {
  const entry = trpc.marketplace.get.useQuery(
    { kind: target.kind, slug: target.slug, source: target.source },
    { retry: false, staleTime: 60_000 }
  );

  if (entry.isLoading)
    return frame === "modal" ? <PageSkeleton /> : <PageFallback />;
  if (entry.error || !entry.data) {
    return (
      <Failure
        frame={frame}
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
    return (
      <GuidedInstall
        target={target}
        pkg={pkg}
        frame={frame}
        onInstalled={onInstalled}
        onDone={onDone}
      />
    );
  }
  // A showcase listing or a blocked source: one step, no rail.
  return (
    <Frame frame={frame}>
      <ObjectPage
        header={packageHeader(pkg, frame)}
        advanced={{ ids: idsOf(pkg) }}
      >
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
              <p className="type-meta leading-relaxed text-foreground/75">
                {mode.reason}
              </p>
            </div>
          </SectionCard>
        )}
      </ObjectPage>
    </Frame>
  );
}

/**
 * The package's identity: its kind, name and promise. The trail back to the
 * Marketplace is the page's; the modal has its own back.
 */
function packageHeader(pkg: CatalogDetail, frame: DetailFrame) {
  return {
    kind: pkg.objectKind,
    noun: catalogKindLabel(pkg.objectKind),
    title: pkg.name,
    summary: promiseOf(pkg),
    status: pkg.installed
      ? { kind: "healthy" as const, label: "Installed" }
      : null,
    breadcrumb:
      frame === "page"
        ? [
            { label: "Marketplace", href: navHref("marketplace") },
            { label: pkg.name },
          ]
        : undefined,
  };
}

/**
 * The package's one-line promise: a capability's (`promise`, S2), a
 * template's (`meta.start.promise`), else its description.
 */
function promiseOf(pkg: CatalogDetail): string | null {
  const own =
    pkg.objectKind === "capability"
      ? capabilityPresentationOf(pkg.definition).promise
      : null;
  if (own) return own;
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
  /** It was sent as a request to an admin (the preview's `needsAdmin`). */
  askedAdmin: boolean;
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
 * install as it would run now. The account's connect is held here, once, so
 * a sign-in started on Add is still the one Ready reads.
 */
function GuidedInstall({
  target,
  pkg,
  frame,
  onInstalled,
  onDone,
}: {
  target: Target;
  pkg: CatalogDetail;
  frame: DetailFrame;
} & Omit<DetailHost, "frame">) {
  const t = useT(CATALOGS);
  const locale = useConsoleLocale();
  const utils = trpc.useUtils();
  const [reinstall, setReinstall] = useState(false);
  const [at, setAt] = useState<StepKey | null>(null);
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
  const isTool = pkg.objectKind === "capability";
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
  // The tool's card (the Tools page's own read): its word on the account
  // (only the card says a listed connection `expired`), and once added, the
  // door to the tool.
  const catalog = trpc.capabilities.catalog.useQuery(CATALOG_INPUT, {
    ...CAPABILITY_READ_OPTIONS,
    retry: false,
    enabled: flowOpen && isTool,
  });
  const cards = catalog.data as readonly InstalledCard[] | undefined;

  const lines = preflight.data
    ? reviewLines(t, preflight.data, {
        dependencies: dependenciesOf(pkg),
        locale,
      })
    : [];
  const need = preflight.data?.workspace ?? null;
  // Connect first, install last (S2): the preview's way to connect, and what
  // only a pod admin can set up for it, are known before anything is tried.
  const connectPlan = connectPlanOf(preflight.data?.connect ?? null);
  const provider = connectPlan?.way.provider ?? null;
  const cardKey = done?.toolKey ?? target.slug;
  const installedState = done?.summary.connection?.state ?? null;
  const cardState =
    cardStateOf(cards, cardKey, provider) ??
    (installedState === "expired" ? "expired" : null);
  const connect = useProviderConnect(provider, {
    cardState,
    // Connected or disconnected: what depends on it is read again.
    onChange: () => {
      void preflight.refetch();
      if (isTool) void catalog.refetch();
    },
  });
  const shownSetup = setup ?? setupNeedFromPreview(preflight.data?.setup);
  const ahead = { setup: shownSetup !== null };
  const opening = at ?? firstStep(need, ahead);
  // A setup the preview no longer names (an admin fixed it): go on.
  const step: StepKey =
    opening === "setup" && !shownSetup ? nextStep("setup", ahead) : opening;
  const steps = installSteps(t, {
    at: step,
    need,
    spaceName: space?.name ?? null,
    setup: shownSetup !== null,
    headline: reviewHeadline(lines),
  });
  const sent = Boolean(done?.summary.proposalId);
  const labelOf = (key: StepKey) =>
    key === "ready" && sent ? t("step.sent") : stepLabel(t, key);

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
        askedAdmin: preflight.data?.needsAdmin === true,
      });
      setAt("ready");
      // What an install can change: the package's own "Installed", the
      // Installed/Tools tabs, and the spaces a template creates.
      void Promise.all([
        utils.marketplace.get.invalidate(),
        utils.capabilities.invalidate(),
        utils.workspaces.invalidate(),
      ]);
      // An install sent for review changed nothing yet.
      if (outcome.status !== "proposed") onInstalled?.(outcome);
    } catch (err) {
      // Something only a person can set up is a step with its fix, never a
      // raw refusal; anything else stays on Add, saying nothing changed.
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
    label: labelOf(s.key),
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
      <Frame frame={frame}>
        <ObjectPage
          header={packageHeader(pkg, frame)}
          advanced={{ ids: idsOf(pkg) }}
        >
          <Provenance pkg={pkg} />
          <InstalledState slug={target.slug} />
          {/* On the pod is not on a computer: a tool that runs on one keeps
              its place card here, so a pod-side add is never the end of it
              (founder, 21 Dec 2026: the Mac install was never offered). */}
          {pkg.runsOn?.includes("computer") && (
            <InstallOnComputer capabilityKey={target.slug} />
          )}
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
      </Frame>
    );
  }

  return (
    <Frame frame={frame} wide>
      <ObjectPage
        header={packageHeader(pkg, frame)}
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
              reassure: step === "ready" ? null : t("rail.reassure"),
            }}
          />
        }
      >
        <section
          aria-labelledby="install-step"
          className="flex flex-col gap-4"
          data-install-step={step}
        >
          {position >= 0 && (
            <StepPosition
              text={t("rail.position", {
                n: position + 1,
                total: steps.length,
                label: labelOf(steps[position]!.key),
              })}
            />
          )}
          <h2
            id="install-step"
            className="type-heading font-medium tracking-tight text-foreground"
          >
            {labelOf(step)}
          </h2>

          {step === "where" && preflight.data && (
            <WhereStep
              t={t}
              need={preflight.data.workspace}
              value={space}
              onChange={setSpace}
              onNext={() => setAt(nextStep("where", ahead))}
            />
          )}

          {step === "setup" && shownSetup && (
            <SetupStep
              t={t}
              need={shownSetup}
              cardState={
                shownSetup.kind === "connection"
                  ? cardStateOf(cards, target.slug, shownSetup.provider)
                  : null
              }
              busy={install.isPending || preflight.isFetching}
              before={setup === null}
              onFields={() => setAt("add")}
              onAgain={() =>
                setup === null ? void preflight.refetch() : void runInstall()
              }
            />
          )}

          {step === "add" && (
            <AddStep
              t={t}
              pkg={pkg}
              preflight={preflight}
              lines={lines}
              where={whereLine(t, need, space?.name ?? null)}
              onChangeWhere={() => setAt("where")}
              plan={connectPlan}
              connect={connect}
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

          {step === "ready" && done && (
            <>
              <ReadyStep
                t={t}
                pkg={pkg}
                done={done}
                spaceId={space?.id ?? null}
                plan={connectPlan}
                connect={connect}
                catalog={catalog}
                cards={cards}
              />
              <GuidesLeftOff guidesOff={done.summary.guidesOff} />
            </>
          )}

          {step === "ready" && done && onDone && (
            <div className="flex flex-wrap items-center gap-2 border-t border-foreground/[0.07] pt-3">
              <Button size="sm" radius="md" variant="flat" onPress={onDone}>
                {t("ready.done")}
              </Button>
            </div>
          )}
        </section>
      </ObjectPage>
    </Frame>
  );
}

const STEP_LABEL = {
  where: "step.where",
  setup: "step.setup",
  add: "step.add",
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

/** The catalog read Ready uses: loading and failed are their own states. */
interface CatalogRead {
  isLoading: boolean;
  error: unknown;
  refetch: () => unknown;
}

type ConnectPlan = NonNullable<ReturnType<typeof connectPlanOf>>;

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

/**
 * Add: ONE screen for what the package gives, what it changes and the add
 * itself (founder dogfood, 13 Dec 2026: "What you get" and "Review and add"
 * said the same thing twice). The hero (its source, up to three outcomes),
 * the ONE review list (where it applies is one line of it), the connect
 * inline when the tool signs in to a service (connect first, install last),
 * the details and confirms it needs, then Install. One filled button
 * (`addActionOf`): "Connect <service>" while the account can be connected
 * here and is not, with Install the quiet "Add without connecting"; else
 * "Add <name> to my pod".
 */
function AddStep({
  t,
  pkg,
  preflight,
  lines,
  where,
  onChangeWhere,
  plan,
  connect,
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
  where: ReturnType<typeof whereLine>;
  onChangeWhere: () => void;
  plan: ConnectPlan | null;
  connect: ProviderConnect | null;
  values: Record<string, string>;
  onValue: (name: string, value: string) => void;
  accepted: Partial<Record<ConfirmKey, boolean>>;
  onAccept: (key: ConfirmKey, value: boolean) => void;
  failure: { message: string; detail: string } | null;
  installing: boolean;
  onInstall: () => void;
}) {
  const data = preflight.data;
  if (!data) return <PreviewState t={t} preflight={preflight} />;
  const outcomes =
    pkg.objectKind === "capability"
      ? capabilityPresentationOf(pkg.definition).outcomes
      : [];
  const missing = data.params.filter(
    (p) => p.required && !p.hasDefault && !values[p.name]?.trim()
  );
  const confirms = confirmItems(data);
  const unconfirmed = confirms.some((c) => accepted[c.key] !== true);
  const blockedHint = installBlockedHint(t, {
    ok: data.ok,
    missing: missing.map((p) => p.label ?? p.name),
    unconfirmed,
  });
  const refreshing = preflight.isFetching;
  const action = addActionOf(plan && connect ? connect.view.kind : null);
  const filled = action.install === "primary";

  return (
    <div className="flex flex-col gap-4">
      <Provenance pkg={pkg} />
      {outcomes.length > 0 && <Outcomes t={t} outcomes={outcomes} />}
      <ReviewList
        t={t}
        lines={lines}
        where={where}
        onChangeWhere={installing ? undefined : onChangeWhere}
      />
      <UpdatePromise />

      {plan && connect && <ConnectBlock t={t} plan={plan} connect={connect} />}

      {data.params.length > 0 && (
        <div className="flex flex-col gap-2">
          <h3 className="type-caption font-medium text-foreground">
            {t("review.details")}
          </h3>
          {data.params.map((p) => (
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
          <h3 className="type-caption font-medium text-foreground">
            {t("review.before", { source: data.sourceName })}
          </h3>
          {confirms.map((c) => (
            <Checkbox
              key={c.key}
              size="sm"
              isSelected={accepted[c.key] === true}
              isDisabled={installing}
              onValueChange={(v) => onAccept(c.key, v)}
            >
              <span className="type-meta text-foreground/80">{c.label}</span>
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
          color={filled ? "primary" : "default"}
          variant={filled ? "solid" : "flat"}
          isDisabled={installing || refreshing || blockedHint !== null}
          isLoading={installing}
          onPress={onInstall}
        >
          {installing
            ? t("review.adding")
            : failure
              ? t("review.retry")
              : data.needsAdmin
                ? t("review.askAdmin")
                : action.label === "add"
                  ? t("review.add", { name: pkg.name })
                  : t("add.without")}
        </Button>
        {blockedHint && !installing && (
          <p className="w-full type-meta text-foreground/65 sm:w-auto">
            {blockedHint}
          </p>
        )}
      </div>
    </div>
  );
}

/**
 * "What it gives your pod": up to three outcomes the capability declares,
 * each a question the pod can now answer, its actions one disclosure away.
 */
function Outcomes({
  t,
  outcomes,
}: {
  t: InstallT;
  outcomes: ReturnType<typeof capabilityPresentationOf>["outcomes"];
}) {
  const locale = useConsoleLocale();
  return (
    <section aria-label={t("what.outcomes")} className="flex flex-col gap-2">
      <h3 className="type-caption font-medium text-foreground">
        {t("what.outcomes")}
      </h3>
      <ul className="grid gap-2 sm:grid-cols-3" data-outcomes>
        {outcomes.map((o) => (
          <li
            key={o.key}
            className="flex flex-col gap-1.5 rounded-lg bg-foreground/[0.03] p-3 ring-1 ring-inset ring-foreground/10"
          >
            <span className="type-caption font-medium leading-snug text-foreground">
              {o.question}
            </span>
            <details>
              <summary
                className={`w-fit cursor-pointer rounded-sm type-meta text-primary ${FOCUS_RING}`}
              >
                {countNoun("verb", o.verbs.length, locale)}
              </summary>
              <ul className="mt-1 flex flex-col gap-0.5 type-meta text-foreground/70">
                {o.verbs.map((v) => (
                  <li key={v}>{resolveToolLabel(v, "imperative")}</li>
                ))}
              </ul>
            </details>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * Connect first, install last (founder, 10 Dec 2026), inline in Add: the
 * recommended way to connect, said as what it means (who acts, what more it
 * gives), connected here with the same section a tool's page uses (its
 * Connect is the screen's filled move while not connected); every other way
 * behind one disclosure. The connection stays if the person stops here.
 */
function ConnectBlock({
  t,
  plan,
  connect,
}: {
  t: InstallT;
  plan: ConnectPlan;
  connect: ProviderConnect;
}) {
  const service = resolveServiceName(plan.way.provider);
  const viewerIsPodAdmin = useConsoleRole() === "admin";
  return (
    <div className="flex flex-col gap-3" data-connect-block>
      <div className="flex flex-col gap-1 rounded-lg bg-foreground/[0.03] p-3 ring-1 ring-inset ring-foreground/10">
        <p className="flex flex-wrap items-center gap-2 type-caption font-medium text-foreground">
          {wayName(t, plan.way, service)}
          <span className="rounded-full bg-primary/10 px-2 py-0.5 type-label font-normal text-primary">
            {t("connect.recommended")}
          </span>
        </p>
        {wayLines(t, plan.way, service).map((line) => (
          <p key={line} className="type-meta text-foreground/70">
            {line}
          </p>
        ))}
      </div>
      <ProviderConnectSection
        connect={connect}
        withAction
        viewerIsPodAdmin={viewerIsPodAdmin}
      />
      {plan.others.length > 0 && (
        <details className="flex flex-col gap-1">
          <summary
            className={`w-fit cursor-pointer rounded-sm type-meta text-primary ${FOCUS_RING}`}
          >
            {t("connect.others", { n: plan.others.length })}
          </summary>
          <ul className="mt-1 flex flex-col gap-2 pl-3">
            {plan.others.map((w) => (
              <li key={w.key} className="flex flex-col gap-0.5">
                <span className="type-meta text-foreground">
                  {wayName(t, w, service)}
                </span>
                {wayLines(t, w, service).map((line) => (
                  <span key={line} className="type-meta text-foreground/65">
                    {line}
                  </span>
                ))}
              </li>
            ))}
          </ul>
          <p className="mt-1 pl-3 type-meta text-foreground/65">
            {t("connect.othersWhen")}
          </p>
        </details>
      )}
      <p className="type-meta text-foreground/65">{t("connect.kept")}</p>
    </div>
  );
}

/**
 * Where an install lands. `required` kinds go INTO a space the person picks;
 * `optional` ones are pod-wide unless one is picked (reached only through the
 * review list's "Change", and then on the rail). The preview is re-read for
 * the space chosen.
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
        <p className="type-meta text-foreground/70">{t("where.ask")}</p>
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
function ReviewList({
  t,
  lines,
  where = null,
  onChangeWhere,
}: {
  t: InstallT;
  lines: ReviewLine[];
  /** Where it applies, as the list's first line when it is not a step. */
  where?: ReturnType<typeof whereLine>;
  onChangeWhere?: () => void;
}) {
  return (
    <ul className="flex flex-col gap-2" data-review-list>
      {where && (
        <li
          key="where"
          className="flex flex-wrap items-center gap-x-1.5"
          data-review-where
        >
          <span className="type-caption text-foreground">{where.text}</span>
          {where.canChange && onChangeWhere && (
            <Button
              size="sm"
              variant="light"
              radius="sm"
              className="h-auto min-h-0 min-w-0 px-1 py-0 type-meta text-primary"
              onPress={onChangeWhere}
            >
              {t("rail.change")}
            </Button>
          )}
        </li>
      )}
      {lines.map((line) => {
        const tone =
          line.tone === "down"
            ? "text-status-down"
            : line.tone === "stale"
              ? "text-status-stale"
              : "text-foreground";
        return (
          <li key={line.key} className="flex flex-col gap-1">
            <span className={`type-caption ${tone}`}>{line.text}</span>
            {line.items.length > 0 &&
              (line.tone === "down" ? (
                <ul className="flex flex-col gap-0.5 break-words pl-3 type-meta text-foreground/70">
                  {line.items.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              ) : (
                <details className="group pl-3">
                  <summary
                    className={`w-fit cursor-pointer rounded-sm type-meta text-primary ${FOCUS_RING}`}
                  >
                    {t("review.seeThem")}
                  </summary>
                  <ul className="mt-1 flex flex-col gap-0.5 break-words type-meta text-foreground/70">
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

/**
 * The pod refused for something only a person can set up: say what, offer
 * its fix in place, keep every choice made. A missing account is connected
 * here with the same section a tool's page and an install request use.
 */
function SetupStep({
  t,
  need,
  cardState,
  busy,
  before = false,
  onFields,
  onAgain,
}: {
  t: InstallT;
  need: SetupNeed;
  /** The tool card's word on this account (`expired` is only the card's). */
  cardState: ReturnType<typeof cardStateOf>;
  busy: boolean;
  /** Named by the preview, before anything was tried (no "add it again"). */
  before?: boolean;
  onFields: () => void;
  onAgain: () => void;
}) {
  const provider = need.kind === "connection" ? need.provider : null;
  const connect = useProviderConnect(provider, { cardState });
  const viewerIsPodAdmin = useConsoleRole() === "admin";
  return (
    <div className="flex flex-col gap-3 rounded-lg bg-status-stale/10 p-4">
      {need.kind === "fields" ? (
        <>
          <p className="type-caption text-foreground">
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
          {!before && (
            <p className="type-caption text-foreground">
              {provider
                ? t("setup.connect", { service: resolveServiceName(provider) })
                : t("setup.connectAny")}
            </p>
          )}
          {connect && (
            <ProviderConnectSection
              connect={connect}
              withAction
              viewerIsPodAdmin={viewerIsPodAdmin}
            />
          )}
          <Button
            size="sm"
            radius="md"
            variant={before ? "solid" : "flat"}
            color={before ? "primary" : "default"}
            className="w-fit"
            isLoading={busy}
            onPress={onAgain}
          >
            {before ? t("setup.check") : t("setup.again")}
          </Button>
        </>
      )}
      <p className="type-meta text-foreground/65">{t("setup.kept")}</p>
    </div>
  );
}

function ReadyStep({
  t,
  pkg,
  done,
  spaceId,
  plan,
  connect,
  catalog,
  cards,
}: {
  t: InstallT;
  pkg: CatalogDetail;
  done: Done;
  /** The space the package was added to, when one was picked. */
  spaceId: string | null;
  plan: ConnectPlan | null;
  connect: ProviderConnect | null;
  catalog: CatalogRead;
  cards: readonly InstalledCard[] | undefined;
}) {
  const { summary } = done;
  if (summary.proposalId) {
    return (
      <div className="flex flex-col gap-3">
        <div className="flex items-start gap-2.5">
          <Clock size={15} className="mt-0.5 shrink-0 text-status-stale" />
          <p className="type-caption leading-relaxed text-foreground/80">
            {done.askedAdmin ? t("ready.askedAdmin") : t("ready.proposed")}
          </p>
        </div>
        <Link
          href={navHref("review", { focus: summary.proposalId })}
          className={LINK_BUTTON}
        >
          {t("ready.openReview")}
        </Link>
      </div>
    );
  }
  // A tool: what it says is the truth about its connection, never only
  // "installed" (founder dogfood, 13 Dec 2026).
  if (pkg.objectKind === "capability") {
    return (
      <ReadyTool
        t={t}
        pkg={pkg}
        toolKey={done.toolKey}
        connection={summary.connection}
        plan={plan}
        connect={connect}
        catalog={catalog}
        cards={cards}
        spaceId={spaceId}
      />
    );
  }
  const pending = summary.tone === "stale";
  const firstSession = firstSessionOf(pkg.definition);
  return (
    <div className="flex flex-col gap-3">
      <TruthLine
        tone={pending ? "stale" : "healthy"}
        headline={
          summary.waitsForSetup
            ? t("ready.waits", { needs: summary.waitsForSetup.join(", ") })
            : pending
              ? summary.sentence
              : t("ready.installed", { name: pkg.name })
        }
        why={null}
      />
      {summary.workspaceId ? (
        <>
          <Link
            href={`/workspaces/${summary.workspaceId}`}
            className={LINK_BUTTON}
          >
            {t("ready.openSpace")}
          </Link>
          {summary.waitsForSetup && (
            <Link
              href={`/marketplace/updates/${encodeURIComponent(pkg.slug)}`}
              prefetch={false}
              className={`w-fit ${QUIET_LINK}`}
            >
              {t("ready.finish")}
            </Link>
          )}
          {summary.waitsForApproval && (
            <Link href={navHref("review")} className={`w-fit ${QUIET_LINK}`}>
              {t("ready.alsoApproval")}
            </Link>
          )}
          {firstSession && (
            <p className="type-meta text-foreground/70">
              {t("ready.firstSession", { title: firstSession.title })}
            </p>
          )}
        </>
      ) : pkg.objectKind === "skill" ? (
        <Link href={navHref("tools")} className={LINK_BUTTON}>
          {t("ready.allTools")}
        </Link>
      ) : null}
    </div>
  );
}

/** Ready's one line: a mark that carries its tone, the words, their why. */
function TruthLine({
  tone,
  headline,
  why,
}: {
  tone: InstallTruth["tone"];
  headline: string;
  why: string | null;
}) {
  const Icon =
    tone === "healthy" ? CheckCircle2 : tone === "stale" ? Clock : CircleAlert;
  const color =
    tone === "healthy"
      ? "text-status-healthy"
      : tone === "stale"
        ? "text-status-stale"
        : tone === "down"
          ? "text-status-down"
          : "text-foreground/60";
  return (
    <div
      className="flex items-start gap-2.5"
      role="status"
      data-ready-tone={tone}
    >
      <Icon size={15} className={`mt-0.5 shrink-0 ${color}`} aria-hidden />
      <div className="flex flex-col gap-0.5">
        <p className="type-caption font-medium leading-relaxed text-foreground">
          {headline}
        </p>
        {why && (
          <p className="type-meta leading-relaxed text-foreground/70">{why}</p>
        )}
      </div>
    </div>
  );
}

/**
 * A tool just added, said truthfully (`installTruthOf`): ready, with Try it
 * (its declared first read on the person's own data) when its connection is
 * connected or it needs none; otherwise what stands between it and running,
 * with the ONE move that fixes it in place: the same connect section Add
 * used (Connect, Reconnect, the wait for the sign-in), or read the connection
 * again when it could not be checked. Once a connect lands, it reads ready.
 * The card is the one `capabilities.catalog` read the Tools page draws: its
 * door is "Open <name>".
 */
function ReadyTool({
  t,
  pkg,
  toolKey,
  connection,
  plan,
  connect,
  catalog,
  cards,
  spaceId,
}: {
  t: InstallT;
  pkg: CatalogDetail;
  toolKey: string | null;
  connection: InstallConnection | null;
  plan: ConnectPlan | null;
  connect: ProviderConnect | null;
  catalog: CatalogRead;
  cards: readonly InstalledCard[] | undefined;
  spaceId: string | null;
}) {
  const firstRun = capabilityPresentationOf(pkg.definition).firstRun;
  const card = installedCardOf(cards ?? [], toolKey);
  const name = card?.name ?? pkg.name;
  const service = plan ? resolveServiceName(plan.way.provider) : name;
  const viewerIsPodAdmin = useConsoleRole() === "admin";
  const pathname = usePathname();
  const truth = installTruthOf(t, {
    connection,
    client: plan && connect ? connect.view.kind : null,
    startFailed: Boolean(connect?.startError),
    name,
    service,
    canTry: firstRun !== null,
    viewerIsPodAdmin,
  });
  // The connect section carries the move while there is one to make there.
  const inSection =
    connect !== null &&
    (truth.status === "not_connected" ||
      truth.status === "reconnect" ||
      truth.status === "connect_failed" ||
      truth.status === "waiting" ||
      truth.status === "unavailable");
  const openFilled = truth.primary === "open";
  const open = card ? (
    <Link
      href={capabilityPageHref(card.id)}
      className={openFilled ? LINK_BUTTON : QUIET_LINK}
    >
      {t("ready.open", { name: card.name })}
    </Link>
  ) : null;
  // No card to open: the Tools list is the door, filled when it is the move.
  const allTools = (
    <Link
      href={navHref("tools")}
      className={openFilled && !card ? LINK_BUTTON : QUIET_LINK}
    >
      {t("ready.allTools")}
    </Link>
  );

  return (
    <div className="flex flex-col gap-3" data-ready-truth={truth.status}>
      <TruthLine tone={truth.tone} headline={truth.headline} why={truth.why} />
      {truth.primary === "try" && firstRun && (
        <TryIt t={t} firstRun={firstRun} spaceId={spaceId} />
      )}
      {inSection && connect && (
        <ProviderConnectSection
          connect={connect}
          withAction
          viewerIsPodAdmin={viewerIsPodAdmin}
        />
      )}
      {!inSection && plan && connect?.view.kind === "connected" && (
        <ConnectionsOf
          anchor={{
            kind: "service",
            id: resolveServiceFamily(plan.way.provider) ?? plan.way.provider,
          }}
          returnTo={pathname}
        />
      )}
      {truth.primary === "retry" && (
        <Button
          size="sm"
          radius="md"
          color="primary"
          className="w-fit"
          onPress={() => {
            connect?.retry();
            void catalog.refetch();
          }}
        >
          {t("truth.retry")}
        </Button>
      )}
      {/* A tool that goes on a computer is placed on one as part of the
          install (founder, 20 Dec 2026). It draws nothing when the pod has
          nothing to put on a computer for it. */}
      {pkg.runsOn?.includes("computer") && (
        <InstallOnComputer capabilityKey={toolKey ?? pkg.slug} />
      )}
      {catalog.isLoading ? (
        <div className="h-4 w-40 rounded bg-foreground/[0.06] shimmer-pulse" />
      ) : catalog.error ? (
        <ResourceRowError
          message={t("ready.toolFailed")}
          onRetry={() => void catalog.refetch()}
        />
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        {open}
        {allTools}
      </div>
    </div>
  );
}

/**
 * Try it: the capability's declared first read (`firstRun`, a read: the pod
 * runs it as the person, no write) on the person's own data, its answer said
 * inline. The arguments it asks for are typed here; a space to run in is the
 * one picked, else the first the person has.
 */
function TryIt({
  t,
  firstRun,
  spaceId,
}: {
  t: InstallT;
  firstRun: CapabilityFirstRun;
  spaceId: string | null;
}) {
  const spaces = trpc.workspaces.list.useQuery(undefined, {
    retry: false,
    enabled: spaceId === null,
  });
  const run = trpc.capabilities.execute.useMutation();
  const [values, setValues] = useState<Record<string, string>>({});
  const [answer, setAnswer] = useState<TryAnswer | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const space = spaceId ?? spaces.data?.[0]?.id ?? null;
  const { args, missing } = firstRunArgs(firstRun, values);

  async function go() {
    if (!space) return;
    setFailed(null);
    try {
      const out = await run.mutateAsync({
        verbId: firstRun.verb,
        workspaceId: space,
        parameters: args,
      });
      setAnswer(tryAnswerOf(out));
    } catch (err) {
      setAnswer(null);
      setFailed(readableError(errorDetail(err)) ?? t("ready.tryRefused"));
    }
  }

  return (
    <section
      aria-label={t("ready.tryTitle")}
      className="flex flex-col gap-2 rounded-lg bg-foreground/[0.03] p-3 ring-1 ring-inset ring-foreground/10"
      data-try-it
    >
      <h3 className="type-caption font-medium text-foreground">
        {t("ready.tryTitle")}
      </h3>
      {(firstRun.ask ?? []).map((a) => (
        <Input
          key={a.name}
          size="sm"
          radius="md"
          variant="bordered"
          label={a.label}
          placeholder={a.example}
          value={values[a.name] ?? ""}
          onValueChange={(v) => setValues((prev) => ({ ...prev, [a.name]: v }))}
          isDisabled={run.isPending}
          className="max-w-xs"
        />
      ))}
      {spaces.error && spaceId === null ? (
        <ResourceRowError
          message={t("where.failed")}
          onRetry={() => void spaces.refetch()}
        />
      ) : !space && !spaces.isLoading ? (
        <p className="type-meta text-foreground/65">{t("ready.tryNoSpace")}</p>
      ) : null}
      <Button
        size="sm"
        radius="md"
        color={answer ? "default" : "primary"}
        variant={answer ? "flat" : "solid"}
        className="w-fit"
        isDisabled={missing.length > 0 || !space}
        isLoading={run.isPending}
        onPress={() => void go()}
      >
        {answer ? t("ready.tryAgain") : t("ready.try")}
      </Button>
      {failed && <p className="type-meta text-status-down">{failed}</p>}
      {answer && <TryResult t={t} answer={answer} />}
    </section>
  );
}

function TryResult({ t, answer }: { t: InstallT; answer: TryAnswer }) {
  switch (answer.kind) {
    case "ran":
      return answer.raw !== null ? (
        <div className="flex flex-col gap-1" role="status">
          <p className="type-meta text-foreground/80">{t("ready.tryRaw")}</p>
          <pre className="max-h-48 overflow-auto rounded-md bg-foreground/[0.04] p-2 type-meta text-foreground/75">
            {answer.raw}
          </pre>
        </div>
      ) : (
        <div className="flex flex-col gap-1" role="status">
          <p className="type-meta text-status-healthy">
            {t("ready.tryFound", { n: answer.count })}
          </p>
          {answer.items.length > 0 && (
            <ul className="flex flex-col gap-0.5 pl-3 type-meta text-foreground/75">
              {answer.items.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          )}
        </div>
      );
    case "proposed":
      return (
        <p className="type-meta text-status-stale" role="status">
          {t("ready.tryProposed")}{" "}
          {answer.proposalId && (
            <Link
              href={navHref("review", { focus: answer.proposalId })}
              className={QUIET_LINK}
            >
              {t("ready.openReview")}
            </Link>
          )}
        </p>
      );
    case "refused":
      return (
        <p className="type-meta text-status-down" role="status">
          {answer.message ?? t("ready.tryRefused")}
        </p>
      );
  }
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
        <p className="type-meta leading-relaxed text-foreground/75">
          {pkg.sourceName} is listed for show only: this package installs from
          the publisher&apos;s site, and nothing from it runs on this pod.
        </p>
        {exit ? (
          <ExitLink exit={exit} label="Open the publisher's site" />
        ) : (
          <p className="type-meta text-foreground/65">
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
    <div className="flex flex-wrap items-center gap-2 type-meta text-foreground/65">
      <span>
        {pkg.official
          ? t("review.provenance.official", { source: pkg.sourceName })
          : t("review.provenance.added", { source: pkg.sourceName })}
      </span>
      <TrustChip trust={pkg.trust} />
    </div>
  );
}

export function Choose({ matches }: { matches: CatalogEntry[] }) {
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
                className={`rounded-sm type-meta font-medium text-primary hover:underline ${FOCUS_RING}`}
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

export function Failure({
  message,
  detail,
  onRetry,
  frame = "page",
}: {
  message: string;
  detail?: string;
  onRetry?: () => void;
  /** In the modal the back is the modal's own. */
  frame?: DetailFrame;
}) {
  return (
    <Frame frame={frame}>
      {frame === "page" && <BackLink />}
      <ResourceRowError
        message={message}
        hint={
          detail ? (
            <CopyButton
              text={detail}
              label="Copy details"
              variant="light"
              ariaLabel="Copy the technical details of this error"
            />
          ) : null
        }
        onRetry={onRetry}
      />
    </Frame>
  );
}

function BackLink() {
  return (
    <Link
      href={navHref("marketplace")}
      className={`inline-flex w-fit items-center gap-1.5 rounded-sm type-meta text-foreground/65 hover:text-foreground ${FOCUS_RING}`}
    >
      <ArrowLeft size={13} /> Marketplace
    </Link>
  );
}
