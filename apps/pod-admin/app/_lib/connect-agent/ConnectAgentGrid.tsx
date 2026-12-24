"use client";

/**
 * "Connect your AI": the tile grid. ONE object (the AI the person wants to
 * connect), ONE job (get it connected), one state at a time:
 *
 *   grid → the way to connect (link, command, steps, computer or web door)
 *        → connecting → waiting for approval → connected
 *   plus failed, catalog empty and needs-Synap-Cloud.
 *
 * Every decision is `_lib/grid-model.ts` (pure, tested); the way to connect
 * is the contract's (`resolveConnect`). The command and steps are COPY text:
 * shown and copied, never run. A failed read is said with a retry, never
 * drawn as connected or as empty.
 *
 * Both onboarding doors mount it with only `audience` (`/start/ai`, the `ai`
 * welcome step: they own Skip, Back and Continue); the Agents page's Add door
 * adds `finish` and `computerBody`.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button, Spinner } from "@heroui/react";
import { Check, Clock, Cloud, Laptop } from "lucide-react";
import { AGENT_CONNECT_COMMAND } from "@synap-core/types/agents";
import { useT } from "../../../lib/i18n/locale-provider";
import { trpc } from "../../../lib/trpc";
import { navHref } from "../../../lib/console-nav";
import { ResourceRowError } from "../../(admin)/components/resource-row";
import { CopyButton } from "../copy-button";
import { ServiceMark } from "../object/service-mark";
import { en, fr } from "./copy";
import {
  CONNECTION_POLL_MS,
  FLOW_START,
  HELP_DELAY_MS,
  catalogOf,
  cloudOf,
  connectionOf,
  deriveScreen,
  helpDoorOf,
  markOf,
  runsOf,
  webConnectHref,
  type FlowState,
  type GridScreen,
  type PickerTemplate,
} from "./_lib/grid-model";

const CATALOGS = { en, fr };
const LINK_CLOUD_HREF = "/link-cloud";

type T = ReturnType<typeof useT<typeof en>>;

export interface ConnectAgentGridProps {
  audience: "admin" | "member";
  /** Told once when the pod counts the AI as connected (a parent's Continue). */
  onConnected?: () => void;
  /** The grid's own last act once connected (a sheet's "Done"); onboarding has none. */
  finish?: { label: string; onPress: () => void };
  /**
   * A way to run a template that needs a computer, drawn by the caller
   * (the Agents page adds it through `machines.addAgent`). Absent = the
   * template's own way to connect.
   */
  computerBody?: (template: PickerTemplate, back: () => void) => ReactNode;
  /**
   * Drawn under the grid while no tile is picked (a caller's own door, e.g.
   * the Agents page's custom agent); gone once a tile is chosen.
   */
  footer?: ReactNode;
  /**
   * The step is not the page's lead step: no action is a filled button
   * (one filled button per page).
   */
  quiet?: boolean;
  /** The level of the grid's headings (default 2; nested under a step, 3). */
  headingLevel?: 2 | 3;
}

const quietLink =
  "type-caption text-foreground/70 underline underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 rounded-sm";

export function ConnectAgentGrid({
  audience,
  onConnected,
  finish,
  computerBody,
  footer,
  quiet = false,
  headingLevel = 2,
}: ConnectAgentGridProps) {
  const t = useT(CATALOGS);
  const [flow, setFlow] = useState<FlowState>(FLOW_START);
  const [waited, setWaited] = useState(false);
  // Only a way that is open and not yet connected asks the pod (see below).
  const [polling, setPolling] = useState(false);
  // A retry the person started (the failed screen's spinner is theirs only).
  const [retrying, setRetrying] = useState(false);
  const wrapper = useRef<HTMLDivElement>(null);
  const pickToken = useRef(0);

  const catalog = trpc.machines.agentTemplates.useQuery(undefined, {
    retry: false,
    staleTime: 60_000,
  });
  const factors = trpc.presence.factors.useQuery(undefined, {
    retry: false,
    staleTime: 30_000,
  });
  const keys = trpc.apiKeys.list.useQuery(undefined, {
    retry: false,
    staleTime: 30_000,
    // While a way is open (and not yet connected) the pod is asked whether
    // the AI arrived.
    refetchInterval: polling ? CONNECTION_POLL_MS : false,
  });

  const catalogRead = catalogOf(catalog);
  const cloudRead = cloudOf(factors);
  const connection = connectionOf(keys);
  const podUrl = typeof window === "undefined" ? "" : window.location.origin;

  const screen = deriveScreen({
    catalog: catalogRead,
    cloud: cloudRead,
    connection,
    flow,
    podUrl,
    hasComputerSlot: computerBody !== undefined,
  });

  const wayOpen =
    screen.screen === "method" ||
    screen.screen === "pod-door" ||
    screen.screen === "approval";
  useEffect(() => setPolling(wayOpen), [wayOpen]);

  // A screen change drops focus to the body when the control that held it
  // goes away: move it to the screen wrapper. Not on first mount, and not
  // for the catalog finishing its first load.
  const seen = useRef<{ screen: string; picked: string | null } | null>(null);
  useEffect(() => {
    const prev = seen.current;
    seen.current = { screen: screen.screen, picked: flow.picked };
    if (!prev) return;
    if (prev.screen === screen.screen && prev.picked === flow.picked) return;
    if (prev.screen === "loading" && prev.picked === flow.picked) return;
    const active = document.activeElement;
    if (
      !active ||
      active === document.body ||
      wrapper.current?.contains(active)
    )
      wrapper.current?.focus();
  }, [screen.screen, flow.picked]);

  useEffect(() => {
    if (screen.screen === "connected") onConnected?.();
  }, [screen.screen, onConnected]);

  const waiting =
    (screen.screen === "method" || screen.screen === "pod-door") &&
    screen.connecting;
  useEffect(() => {
    setWaited(false);
    if (!waiting) return;
    const id = setTimeout(() => setWaited(true), HELP_DELAY_MS);
    return () => clearTimeout(id);
  }, [waiting, flow.picked]);

  // The counts when the tile was picked, from a FRESH read (the cached list
  // may be 30 s old: an AI connected in another tab is not this one). A
  // failed refetch leaves no baseline: the keys query reads as failed and
  // the screen says so, never "connected"; its Retry takes the baseline.
  const takeBaseline = (
    slug: string,
    fresh: { isError: boolean; data: unknown } | undefined
  ) => {
    if (!fresh || fresh.isError) return;
    const read = connectionOf({
      isError: false,
      data: fresh.data as Parameters<typeof connectionOf>[0]["data"],
    });
    if (read.kind !== "read") return;
    setFlow((f) =>
      f.picked === slug && !f.baseline
        ? {
            ...f,
            baseline: { connected: read.connected, awaiting: read.awaiting },
          }
        : f
    );
  };
  const pick = async (slug: string) => {
    const token = ++pickToken.current;
    setFlow({
      picked: slug,
      acted: false,
      baseline: null,
      showAll: flow.showAll,
    });
    const fresh = await keys.refetch();
    if (token === pickToken.current) takeBaseline(slug, fresh);
  };
  const reset = () => {
    pickToken.current += 1;
    setFlow({ ...FLOW_START, showAll: flow.showAll });
  };
  const acted = () => setFlow((f) => (f.acted ? f : { ...f, acted: true }));
  const retry = (of: "catalog" | "cloud" | "connection") => {
    setRetrying(true);
    const picked = flow.picked;
    void (of === "catalog" ? catalog : of === "cloud" ? factors : keys)
      .refetch()
      .then((res) => {
        if (of === "connection" && picked) takeBaseline(picked, res);
      })
      .finally(() => setRetrying(false));
  };

  return (
    <div
      ref={wrapper}
      tabIndex={-1}
      data-connect-agent-grid={audience}
      className="flex flex-col gap-3 focus:outline-none"
    >
      <Screen
        t={t}
        audience={audience}
        screen={screen}
        picked={flow.picked !== null}
        retrying={retrying}
        quiet={quiet}
        H={headingLevel === 3 ? "h3" : "h2"}
        waitedMs={waited ? HELP_DELAY_MS : 0}
        finish={finish}
        computerBody={computerBody}
        onPick={pick}
        onReset={reset}
        onActed={acted}
        onRetry={retry}
        onShowAll={(all) => setFlow((f) => ({ ...f, showAll: all }))}
      />
      {flow.picked === null ? footer : null}
    </div>
  );
}

interface ScreenProps {
  t: T;
  audience: "admin" | "member";
  screen: GridScreen;
  picked: boolean;
  retrying: boolean;
  quiet: boolean;
  H: "h2" | "h3";
  waitedMs: number;
  finish: ConnectAgentGridProps["finish"];
  computerBody: ConnectAgentGridProps["computerBody"];
  onPick: (slug: string) => void | Promise<void>;
  onReset: () => void;
  onActed: () => void;
  onRetry: (of: "catalog" | "cloud" | "connection") => void;
  onShowAll: (all: boolean) => void;
}

function Screen(p: ScreenProps) {
  const { t, screen } = p;
  switch (screen.screen) {
    case "loading":
      return (
        <p
          role="status"
          className="flex items-center gap-2 type-caption text-foreground/70"
        >
          <Spinner size="sm" /> {t("loading")}
        </p>
      );

    case "failed":
      return (
        <div className="flex flex-col items-start gap-2">
          <ResourceRowError
            message={t(`failed.${screen.of}`)}
            retrying={p.retrying}
            onRetry={() => p.onRetry(screen.of)}
          />
          {p.picked ? (
            <button type="button" className={quietLink} onClick={p.onReset}>
              {t("change")}
            </button>
          ) : null}
        </div>
      );

    case "empty":
      return (
        <div className="flex flex-col items-start gap-3">
          <Status icon={<Cloud className="h-4 w-4" />}>
            <b className="font-medium text-foreground">{t("empty.title")}</b>
            <span className="text-foreground/70">{t("empty.sub")}</span>
          </Status>
          <Command text={AGENT_CONNECT_COMMAND} />
          <CopyButton
            text={AGENT_CONNECT_COMMAND}
            label={t("empty.copy")}
            copiedLabel={t("copied")}
          />
          <button
            type="button"
            className={quietLink}
            onClick={() => p.onRetry("catalog")}
          >
            {t("empty.retry")}
          </button>
        </div>
      );

    case "grid":
      return (
        <>
          <ul
            aria-label={t("grid.label")}
            className="grid list-none grid-cols-1 gap-2 p-0 sm:grid-cols-2"
          >
            {screen.shown.map((tpl) => (
              <li key={tpl.slug}>
                <Tile t={t} template={tpl} onPick={p.onPick} />
              </li>
            ))}
          </ul>
          {screen.total > screen.shown.length || screen.showAll ? (
            <div>
              <button
                type="button"
                className={quietLink}
                aria-expanded={screen.showAll}
                onClick={() => p.onShowAll(!screen.showAll)}
              >
                {screen.showAll
                  ? t("showFewer")
                  : t("showAll", { n: screen.total })}
              </button>
            </div>
          ) : null}
        </>
      );

    case "computer":
      return (
        <>
          <Choice t={t} template={screen.template} onReset={p.onReset} />
          {p.computerBody?.(screen.template, p.onReset)}
        </>
      );

    case "needs-cloud":
      return (
        <>
          <Choice
            t={t}
            template={screen.template}
            onReset={p.onReset}
            label={t("cloud.other")}
          />
          <Status icon={<Cloud className="h-4 w-4" />}>
            <b className="font-medium text-foreground">
              {t("cloud.title", { name: screen.template.name })}
            </b>
            <span className="text-foreground/70">
              {t("cloud.sub", { name: screen.template.name })}
            </span>
          </Status>
          <div>
            <Button
              as="a"
              href={LINK_CLOUD_HREF}
              color={p.quiet ? "default" : "primary"}
              radius="md"
              size="sm"
            >
              {t("cloud.link")}
            </Button>
          </div>
        </>
      );

    case "approval":
      return (
        <>
          <Choice t={t} template={screen.template} onReset={p.onReset} />
          {p.audience === "admin" ? (
            <>
              <Status icon={<Clock className="h-4 w-4" />}>
                <b className="font-medium text-foreground">
                  {t("approval.admin.title")}
                </b>
                <span className="text-foreground/70">
                  {t("approval.admin.sub", { name: screen.template.name })}
                </span>
              </Status>
              <div>
                <Button
                  as="a"
                  href={navHref("review")}
                  color={p.quiet ? "default" : "primary"}
                  radius="md"
                  size="sm"
                >
                  {t("approval.admin.open")}
                </Button>
              </div>
            </>
          ) : (
            <Status icon={<Clock className="h-4 w-4" />}>
              <b className="font-medium text-foreground">
                {t("approval.member.title")}
              </b>
              <span className="text-foreground/70">
                {t("approval.member.sub", { name: screen.template.name })}
              </span>
            </Status>
          )}
        </>
      );

    case "connected":
      return (
        <>
          <Status
            icon={<Check className="h-5 w-5 text-status-healthy" />}
            label={t("connected.mark")}
          >
            <span className="flex items-center gap-2">
              <Mark template={screen.template} size={20} />
              <b className="font-medium text-foreground">
                {screen.template.name}
              </b>
            </span>
            <span className="text-foreground/70">{t("connected.sub")}</span>
          </Status>
          <div className="flex flex-wrap items-center gap-3">
            {p.finish ? (
              <Button
                color={p.quiet ? "default" : "primary"}
                radius="md"
                size="sm"
                onPress={p.finish.onPress}
              >
                {p.finish.label}
              </Button>
            ) : null}
            <button type="button" className={quietLink} onClick={p.onReset}>
              {t("connected.another")}
            </button>
          </div>
        </>
      );

    case "method":
    case "pod-door":
      return <Way {...p} screen={screen} />;
  }
}

/** One tile: the AI's mark, its name and where it runs. One button, one door. */
function Tile({
  t,
  template,
  onPick,
}: {
  t: T;
  template: PickerTemplate;
  onPick: (slug: string) => void | Promise<void>;
}) {
  const where = t(
    runsOf(template) === "computer" ? "tile.computer" : "tile.web"
  );
  return (
    <button
      type="button"
      onClick={() => onPick(template.slug)}
      className="flex min-h-14 w-full items-center gap-3 rounded-medium px-3 py-2 text-left ring-1 ring-inset ring-foreground/10 transition-colors hover:bg-content2/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
    >
      <Mark template={template} size={24} />
      <span className="flex min-w-0 flex-col">
        <span className="type-row-title font-medium text-foreground">
          {template.name}
        </span>
        <span className="type-meta text-foreground/65">{where}</span>
      </span>
    </button>
  );
}

/** The AI's logo: its `mark`, else its slug; an unknown one draws the neutral glyph. */
function Mark({ template, size }: { template: PickerTemplate; size: number }) {
  return <ServiceMark service={markOf(template)} size={size} decorative />;
}

/** The chosen AI, and the way back to the grid. */
function Choice({
  t,
  template,
  onReset,
  label,
}: {
  t: T;
  template: PickerTemplate;
  onReset: () => void;
  label?: string;
}) {
  return (
    <div className="flex items-center gap-3 rounded-medium px-3 py-2 ring-1 ring-inset ring-foreground/10">
      <Mark template={template} size={20} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="type-row-title font-medium text-foreground">
          {template.name}
        </span>
        <span className="type-meta text-foreground/65">
          {t(runsOf(template) === "computer" ? "tile.computer" : "tile.web")}
        </span>
      </span>
      <button
        type="button"
        className={quietLink}
        aria-label={label ?? t("change.named", { name: template.name })}
        onClick={onReset}
      >
        {label ?? t("change")}
      </button>
    </div>
  );
}

function Status({
  icon,
  label,
  children,
}: {
  icon: ReactNode;
  label?: string;
  children: ReactNode;
}) {
  return (
    <div role="status" className="flex items-start gap-3 type-caption">
      <span className="mt-0.5 shrink-0 text-foreground/70" aria-label={label}>
        {icon}
      </span>
      <span className="flex min-w-0 flex-col gap-0.5">{children}</span>
    </div>
  );
}

/** Copy text shown as written, in mono. Never run. */
function Command({ text }: { text: string }) {
  return (
    <code className="block min-w-0 max-w-full break-all rounded-md bg-foreground/[0.06] px-2.5 py-1.5 font-mono type-meta text-foreground">
      {text}
    </code>
  );
}

/** The way to connect the chosen AI, and the wait that follows its act. */
function Way(
  p: ScreenProps & {
    screen: Extract<GridScreen, { screen: "method" | "pod-door" }>;
  }
) {
  const { t, screen, H } = p;
  const name = screen.template.name;
  const connecting = screen.connecting;
  const help = connecting ? helpDoorOf(screen.template, p.waitedMs) : null;

  let body: ReactNode;
  if (screen.screen === "pod-door") {
    body =
      screen.door === "cli" ? (
        <section className="flex flex-col items-start gap-2">
          <H className="type-row-title font-medium text-foreground">
            {t("cli.title", { name })}
          </H>
          <span className="inline-flex items-center gap-1.5 type-meta text-foreground/70">
            <Laptop aria-hidden className="h-3.5 w-3.5" /> {t("cli.needs")}
          </span>
          <Command text={AGENT_CONNECT_COMMAND} />
          <CopyButton
            text={AGENT_CONNECT_COMMAND}
            label={t("command.copy")}
            copiedLabel={t("copied")}
            color={connecting || p.quiet ? "default" : "primary"}
            onResult={(ok) => ok && p.onActed()}
          />
          <p className="type-caption text-foreground/70">
            {t(
              p.audience === "admin" ? "cli.waits.admin" : "cli.waits.member",
              { name }
            )}
          </p>
        </section>
      ) : (
        <section className="flex flex-col items-start gap-2">
          <H className="type-row-title font-medium text-foreground">
            {t("web.title", { name })}
          </H>
          <p className="type-caption text-foreground/70">
            {t("web.body", { name })}
          </p>
          <Button
            as="a"
            href={webConnectHref(name)}
            target="_blank"
            rel="noopener noreferrer"
            color={connecting || p.quiet ? "default" : "primary"}
            radius="md"
            size="sm"
            onPress={p.onActed}
          >
            {t("web.open", { name })}
          </Button>
        </section>
      );
  } else {
    const { resolved } = screen;
    const tone = connecting || p.quiet ? "default" : "primary";
    if (resolved.method === "deeplink" && screen.deeplink) {
      body = (
        <section className="flex flex-col items-start gap-2">
          <H className="type-row-title font-medium text-foreground">
            {t("link.title", { name })}
          </H>
          <p className="type-caption text-foreground/70">
            {t("link.body", { name })}
          </p>
          <Button
            as="a"
            href={screen.deeplink}
            color={tone}
            radius="md"
            size="sm"
            onPress={p.onActed}
          >
            {t("link.open", { name })}
          </Button>
          <CopyButton
            text={screen.deeplink}
            label={t("link.copy")}
            copiedLabel={t("copied")}
            variant="light"
            onResult={(ok) => ok && p.onActed()}
          />
        </section>
      );
    } else if (resolved.method === "command" && resolved.command) {
      body = (
        <section className="flex flex-col items-start gap-2">
          <H className="type-row-title font-medium text-foreground">
            {t("command.title", { name })}
          </H>
          <p className="type-caption text-foreground/70">{t("command.body")}</p>
          <Command text={resolved.command} />
          <CopyButton
            text={resolved.command}
            label={t("command.copy")}
            copiedLabel={t("copied")}
            color={tone}
            onResult={(ok) => ok && p.onActed()}
          />
        </section>
      );
    } else {
      const docs = screen.template.connect?.docs;
      body = (
        <section className="flex flex-col items-start gap-2">
          <H className="type-row-title font-medium text-foreground">
            {t("steps.title", { name })}
          </H>
          <ol className="flex list-decimal flex-col gap-1 pl-5 type-caption text-foreground/80">
            {(resolved.steps ?? []).map((s, i) => (
              <li key={i}>{s}</li>
            ))}
          </ol>
          <CopyButton
            text={resolved.mcpUrl}
            label={t("steps.copy")}
            copiedLabel={t("copied")}
            color={tone}
            onResult={(ok) => ok && p.onActed()}
          />
          {docs ? (
            <a
              href={docs}
              target="_blank"
              rel="noopener noreferrer"
              className={quietLink}
            >
              {t("steps.docs")}
            </a>
          ) : null}
        </section>
      );
    }
  }

  return (
    <>
      <Choice t={t} template={screen.template} onReset={p.onReset} />
      {connecting ? (
        <>
          <Status icon={<Spinner size="sm" />}>
            <b className="font-medium text-foreground">
              {t("connecting.title", { name })}
            </b>
            <span className="text-foreground/70">{t("connecting.sub")}</span>
          </Status>
          <details>
            <summary className={`${quietLink} cursor-pointer`}>
              {t("connecting.steps")}
            </summary>
            <div className="pt-2">{body}</div>
          </details>
          {help ? (
            <a
              href={help.href}
              {...(help.kind === "docs"
                ? { target: "_blank", rel: "noopener noreferrer" }
                : {})}
              className={quietLink}
            >
              {t(help.kind === "docs" ? "connecting.help" : "connecting.other")}
            </a>
          ) : null}
        </>
      ) : (
        body
      )}
    </>
  );
}
