"use client";

/**
 * `/welcome` drawn: ONE object (the member's setup), ONE job (finish what is
 * left, a step at a time). Presentational: the model and the data come in as
 * props (`welcome-island.tsx` reads the pod), so every state renders in a
 * test. Only the current and the next step are open; the rest are one quiet
 * row. A skipped step can be reopened; nothing here is a stored "done".
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button, Spinner } from "@heroui/react";
import { CheckCircle2, Circle, MinusCircle } from "lucide-react";
import { resolveServiceName } from "@synap-core/types/service-marks";
import { useT } from "../../../lib/i18n/locale-provider";
import { ExitLink } from "../../../lib/exit-link";
import { publisherExit } from "../../../lib/open-in";
import { HostName } from "../../_lib/host-name";
import { ServiceMark } from "../../_lib/object/service-mark";
import { ResourceRowError } from "../../(admin)/components/resource-row";
import { sourcesConnectPath } from "../../accounts/connect/_lib/landing-model";
import { WELCOME_CATALOGS } from "./copy";
import { KeepYourAccess } from "../../_lib/keep-access/KeepYourAccess";
import { ConnectAgentGrid } from "../../_lib/connect-agent/ConnectAgentGrid";
import type {
  AccountsFact,
  ApprovedAppLike,
  MemberSetup,
  MemberSetupStep,
  Read,
  WelcomeStepId,
} from "./welcome-model";

/** Lists cap here, with a "Show all" (ui-composition: lists are capped). */
export const WELCOME_LIST_CAP = 4;

/** Every tappable control here has a 44 px hit area (the app's `min-h-11`). */
const HIT = "min-h-11 min-w-11";
/** A heading that takes focus from code: ring shown, never in the tab order. */
const FOCUS_RING =
  "rounded-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";
const PAGE_TITLE_ID = "welcome-title";

export interface WelcomeViewProps {
  setup: MemberSetup;
  accounts: Read<AccountsFact>;
  apps: readonly ApprovedAppLike[] | undefined;
  onSkip: (id: WelcomeStepId) => void;
  onReopen: (id: WelcomeStepId) => void;
  onRetry: () => void;
  retrying: boolean;
  /** The step the person asked for from Home: it takes focus, and a door back is drawn. */
  asked?: WelcomeStepId | null;
  /** Where the done state leads (Home). */
  homeHref?: string;
}

const TITLE = {
  accounts: "step.accounts.title",
  apps: "step.apps.title",
  ai: "step.ai.title",
  access: "step.access.title",
} as const;

export function WelcomeView(props: WelcomeViewProps) {
  const t = useT(WELCOME_CATALOGS);
  const { setup } = props;
  const loading = setup.steps.every((s) => s.state === "checking");

  // After "Skip" the button the person pressed is gone: send focus to the
  // next step's heading (or the page title when nothing is left to do).
  const focusAfterSkip = useRef(false);
  useEffect(() => {
    if (!focusAfterSkip.current) return;
    focusAfterSkip.current = false;
    const next = setup.current
      ? document.getElementById(`welcome-${setup.current}`)
      : null;
    (next ?? document.getElementById(PAGE_TITLE_ID))?.focus();
  });
  const onSkip = (id: WelcomeStepId) => {
    focusAfterSkip.current = true;
    props.onSkip(id);
  };

  // Opened on one step: start there, once it is known.
  const { asked } = props;
  const focusAsked = useRef(!!asked);
  useEffect(() => {
    if (!focusAsked.current || !asked || loading) return;
    focusAsked.current = false;
    document.getElementById(`welcome-${asked}`)?.focus();
  }, [asked, loading]);

  if (setup.complete) {
    return (
      <div className="flex flex-col items-start gap-3" data-welcome="done">
        <CheckCircle2 aria-hidden className="h-8 w-8 text-success" />
        <h1
          id={PAGE_TITLE_ID}
          tabIndex={-1}
          className={`font-heading type-title font-medium text-foreground ${FOCUS_RING}`}
        >
          {t("done.title")}
        </h1>
        <p className="type-caption leading-relaxed text-foreground/65">
          {t("done.line")}
        </p>
        <Button
          as="a"
          href={props.homeHref ?? "/home"}
          color="primary"
          radius="md"
          size="md"
          className={HIT}
        >
          {t("done.home")}
        </Button>
      </div>
    );
  }

  // The current step leads with the one filled button; while it cannot (being
  // checked, or failed), the first live OPEN one does.
  const open = setup.steps.filter((s) => s.live && s.state === "open");
  const leadId = (open.find((s) => s.id === setup.current) ?? open[0])?.id;
  return (
    <div className="flex flex-col gap-4" data-welcome="steps">
      <div className="flex flex-col gap-1.5">
        <h1
          id={PAGE_TITLE_ID}
          tabIndex={-1}
          className={`font-heading type-title font-medium text-foreground ${FOCUS_RING}`}
        >
          {t("page.title")}
        </h1>
        <p className="type-caption leading-relaxed text-foreground/65">
          {t("page.lead")}
        </p>
      </div>
      {/* One live region that is always there (a region added together with
          its text is often not announced): it says loading, then where to start. */}
      <div role="status" aria-live="polite">
        {loading ? (
          <div className="flex items-center gap-3 text-sm text-foreground/65">
            <Spinner size="sm" /> {t("state.loading")}
          </div>
        ) : setup.current ? (
          <p className="sr-only">
            {t("state.ready", {
              n: setup.steps.findIndex((s) => s.id === setup.current) + 1,
              of: setup.steps.length,
              title: t(TITLE[setup.current]),
            })}
          </p>
        ) : null}
      </div>
      <ol className="flex flex-col gap-3">
        {setup.steps.map((step, i) => (
          <li key={step.id} data-step={step.id} data-state={step.state}>
            {step.live ? (
              <LiveStep
                step={step}
                n={i + 1}
                of={setup.steps.length}
                isCurrent={setup.current === step.id}
                lead={leadId === step.id}
                {...props}
                onSkip={onSkip}
              />
            ) : (
              <QuietStep
                step={step}
                accounts={props.accounts}
                onReopen={props.onReopen}
              />
            )}
          </li>
        ))}
      </ol>
      {asked ? (
        <Button
          as="a"
          href={props.homeHref ?? "/home"}
          size="sm"
          variant="light"
          radius="md"
          className={`self-start ${HIT}`}
        >
          {t("done.home")}
        </Button>
      ) : null}
    </div>
  );
}

function Mark({ state }: { state: MemberSetupStep["state"] }) {
  if (state === "done")
    return <CheckCircle2 aria-hidden className="h-4 w-4 text-success" />;
  if (state === "skipped")
    return <MinusCircle aria-hidden className="h-4 w-4 text-foreground/50" />;
  return <Circle aria-hidden className="h-4 w-4 text-foreground/40" />;
}

/** A step that is not live: its name and its mark, nothing to press unless skipped. */
function QuietStep({
  step,
  accounts,
  onReopen,
}: {
  step: MemberSetupStep;
  accounts: Read<AccountsFact>;
  onReopen: (id: WelcomeStepId) => void;
}) {
  const t = useT(WELCOME_CATALOGS);
  // An empty answer says so, never a blank (a failed read is its own state).
  const why =
    step.state === "done" && step.nothingToDo
      ? step.id === "accounts"
        ? accounts.state === "read" && accounts.data.kind === "no_broker"
          ? t("accounts.noBroker")
          : t("accounts.none")
        : step.id === "apps"
          ? t("apps.none")
          : null
      : null;
  const word =
    step.state === "done"
      ? t("step.done")
      : step.state === "skipped"
        ? t("step.skipped")
        : t("step.later");
  return (
    <div className="flex flex-col gap-0.5 type-caption text-foreground/65">
      <div className="flex items-center gap-2">
        <Mark state={step.state} />
        <span className="flex-1">{t(TITLE[step.id])}</span>
        <span className="type-meta">{word}</span>
        {step.state === "skipped" ? (
          <Button
            size="sm"
            variant="light"
            radius="md"
            className={HIT}
            onPress={() => onReopen(step.id)}
          >
            {t("step.reopen")}
          </Button>
        ) : null}
      </div>
      {why ? <p className="pl-6 type-meta">{why}</p> : null}
    </div>
  );
}

function LiveStep(
  props: WelcomeViewProps & {
    step: MemberSetupStep;
    n: number;
    of: number;
    isCurrent: boolean;
    lead: boolean;
  }
) {
  const t = useT(WELCOME_CATALOGS);
  const { step } = props;
  return (
    <section
      className="flex flex-col gap-3 rounded-medium p-3 ring-1 ring-inset ring-foreground/10"
      aria-labelledby={`welcome-${step.id}`}
    >
      <div className="flex flex-col gap-0.5">
        <p className="type-meta text-foreground/65">
          {props.isCurrent
            ? t("step.stepOf", { n: props.n, of: props.of })
            : t("step.next")}
        </p>
        <h2
          id={`welcome-${step.id}`}
          tabIndex={-1}
          className={`type-row-title font-medium text-foreground ${FOCUS_RING}`}
        >
          {t(TITLE[step.id])}
        </h2>
      </div>
      {step.state === "failed" ? (
        <ResourceRowError
          compact
          message={t("step.failed")}
          retrying={props.retrying}
          onRetry={props.onRetry}
        />
      ) : step.state === "checking" ? (
        <Spinner size="sm" />
      ) : (
        <StepBody {...props} />
      )}
      {step.state === "open" ? (
        <Button
          size="sm"
          variant="light"
          radius="md"
          className={`self-start ${HIT}`}
          onPress={() => props.onSkip(step.id)}
        >
          {t("step.skip")}
        </Button>
      ) : null}
    </section>
  );
}

function StepBody(
  props: WelcomeViewProps & { step: MemberSetupStep; lead: boolean }
) {
  if (props.step.id === "accounts") return <AccountsBody {...props} />;
  if (props.step.id === "apps") return <AppsBody {...props} />;
  if (props.step.id === "ai") return <AiBody {...props} />;
  return <KeepYourAccess headingLevel="h3" />;
}

function Capped<T>({
  items,
  render,
}: {
  items: readonly T[];
  render: (item: T) => ReactNode;
}) {
  const t = useT(WELCOME_CATALOGS);
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(0, WELCOME_LIST_CAP);
  return (
    <>
      <ul className="flex flex-col gap-2">{shown.map(render)}</ul>
      {!all && items.length > WELCOME_LIST_CAP ? (
        <Button
          size="sm"
          variant="light"
          radius="md"
          className={`self-start ${HIT}`}
          onPress={() => setAll(true)}
        >
          {t("list.showAll", { n: items.length })}
        </Button>
      ) : null}
    </>
  );
}

function AccountsBody({
  accounts,
  lead,
}: WelcomeViewProps & { lead: boolean }) {
  const t = useT(WELCOME_CATALOGS);
  // A live accounts step always has something to connect (else it is done).
  if (accounts.state !== "read" || accounts.data.kind !== "read") return null;
  const { offered } = accounts.data;
  const firstToConnect = offered.find((o) => !o.connected)?.providerId;
  return (
    <>
      <Note>{t("accounts.lead")}</Note>
      <Capped
        items={offered}
        render={(o) => (
          <li
            key={o.providerId}
            className="flex items-center gap-2 type-caption"
            data-account={o.providerId}
          >
            <ServiceMark service={o.providerId} size={18} decorative />
            <span className="min-w-0 flex-1 break-words text-foreground">
              {o.name || resolveServiceName(o.providerId)}
            </span>
            {o.connected ? (
              <span className="type-meta text-foreground/65">
                {o.waitsOnApproval
                  ? t("accounts.waits")
                  : t("accounts.connected")}
              </span>
            ) : (
              <Button
                as="a"
                aria-label={t("accounts.connect.named", {
                  name: o.name || resolveServiceName(o.providerId),
                })}
                href={sourcesConnectPath({
                  service: o.providerId,
                  returnTo: "/welcome",
                })}
                size="sm"
                radius="md"
                className={HIT}
                color={
                  lead && o.providerId === firstToConnect
                    ? "primary"
                    : "default"
                }
                variant={
                  lead && o.providerId === firstToConnect ? "solid" : "flat"
                }
              >
                {t("accounts.connect")}
              </Button>
            )}
          </li>
        )}
      />
    </>
  );
}

function AppsBody({ apps }: WelcomeViewProps) {
  const t = useT(WELCOME_CATALOGS);
  // A live apps step always has an app to show (else it is done).
  if (!apps || apps.length === 0) return null;
  return (
    <>
      <Note>{t("apps.lead")}</Note>
      <Capped
        items={apps}
        render={(app) => {
          const exit = publisherExit(app.href);
          return (
            <li
              key={app.clientId ?? app.href ?? app.name}
              className="flex items-center gap-2 type-caption"
            >
              <span className="min-w-0 flex-1 break-words">
                {app.verified || !app.domain ? (
                  <span className="text-foreground">{app.name}</span>
                ) : (
                  <HostName host={app.domain} className="text-foreground" />
                )}
              </span>
              {exit ? (
                <ExitLink
                  exit={exit}
                  label={t("apps.open")}
                  ariaLabel={t("apps.open.named", { name: app.name })}
                />
              ) : null}
            </li>
          );
        }}
      />
    </>
  );
}

/**
 * The member's way to connect an AI: the tile grid, which carries its own
 * doors (an AI app's link, the computer, the web). Skip is the step's.
 */
function AiBody({ lead }: WelcomeViewProps & { lead: boolean }) {
  const t = useT(WELCOME_CATALOGS);
  return (
    <>
      <Note>{t("ai.lead")}</Note>
      <ConnectAgentGrid audience="member" quiet={!lead} headingLevel={3} />
    </>
  );
}

function Note({ children }: { children: ReactNode }) {
  return (
    <p className="type-caption leading-relaxed text-foreground/70">
      {children}
    </p>
  );
}
