"use client";

/**
 * Setting up dictation: the door the input draws in the microphone's place
 * when the pod cannot write down speech yet (`setupDoorShown`), and the same
 * door in the Dictation section of AI providers
 * (`(admin)/intelligence/_lib/dictation-section.tsx`).
 *
 * One door opens ONE list: the engines this viewer can reach now, each with
 * what happens to the audio (`voiceSetupView`; rule ui-composition §12).
 * The pod's engines come with the status read the door already made; the
 * catalog's tools are read when it opens. A provider option opens that provider's
 * page; an add option opens the existing add form, prefilled
 * (`AddProviderModal`); a computer tool opens its Marketplace page, where
 * it is installed or asked for, or, once it is on one of the viewer's
 * computers, that computer's page. Once a provider is added, the status is
 * asked again, so the microphone appears without a reload. A read that has
 * not answered within `SETUP_READ_TIMEOUT_MS` is said as failed, with Try
 * again: the list never waits without end.
 */

import {
  Button,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Spinner,
  Tooltip,
} from "@heroui/react";
import { useQueryClient } from "@tanstack/react-query";
import { Cpu, Laptop, Mic, Plus, type LucideIcon } from "lucide-react";
import Link from "next/link";
import {
  type DOMAttributes,
  type MouseEvent as ReactMouseEvent,
  useEffect,
  useRef,
  useState,
} from "react";

import { useT } from "../../../lib/i18n/locale-provider";
import { trpc } from "../../../lib/trpc";
import { useConsoleGate } from "../../(admin)/components/side-nav-role";
import {
  useMarketplaceModal,
  type MarketplaceModalRequest,
} from "../../(admin)/marketplace/_lib/marketplace-modal";
import { AddProviderModal } from "../../(admin)/intelligence/_lib/add-provider-modal";
import {
  StatusPill,
  type StatusKind,
} from "../../(admin)/components/status-pill";
import { ICON_TIP, returnFocus } from "./command-bar-model";
import { useVoiceDoor, VOICE_DOOR_QUERY_KEY } from "./voice-door";
import {
  VOICE_SETUP_CATALOGS,
  type VoiceSetupCopyKey,
} from "./voice-setup-copy";
import {
  enginesRead,
  SETUP_READ_TIMEOUT_MS,
  TRANSCRIBE_FIND,
  voiceSetupView,
  type Read,
  type SetupOption,
  type SetupWords,
  type ToolMark,
  type TranscribingPreset,
  type VoiceSetupView,
  TRANSCRIBE_INTENT,
} from "./voice-setup-model";

interface QueryLike<T> {
  data: T | undefined;
  isError: boolean;
  isFetching: boolean;
}

/**
 * A query as the view reads it. A read past its time is failed; a read
 * asked again after a failure is loading (Try again shows it working); an
 * answer, even a late one, always wins.
 */
function readOf<T>(q: QueryLike<T>, timedOut: boolean): Read<T> {
  if (q.data !== undefined) return { state: "read", value: q.data };
  if (timedOut) return { state: "failed" };
  if (q.isFetching) return { state: "loading" };
  return q.isError ? { state: "failed" } : { state: "loading" };
}

const waiting = (q: QueryLike<unknown>) =>
  q.data === undefined && (q.isFetching || !q.isError);

/** True once `pending` has lasted `SETUP_READ_TIMEOUT_MS`; each attempt starts again. */
function useTimedOut(pending: boolean, attempt: number): boolean {
  const [out, setOut] = useState(false);
  useEffect(() => {
    setOut(false);
    if (!pending) return;
    const timer = setTimeout(() => setOut(true), SETUP_READ_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [pending, attempt]);
  return out && pending;
}

/**
 * The engines this viewer can reach. The pod's engines come with the door's
 * own status read (`useVoiceDoor`, asked again as the list opens so a tool
 * installed since shows); the catalog's tools are read only while the list
 * is open.
 */
function useVoiceSetup(open: boolean) {
  // What the viewer may open (`useConsoleGate`), not the console they are
  // shown: an owner with operations off keeps the provider pages and doors.
  const managesProviders = useConsoleGate() === "admin";
  const door = useVoiceDoor();
  const tools = trpc.knowledge.find.useQuery(
    {
      query: TRANSCRIBE_FIND.query,
      catalogs: [...TRANSCRIBE_FIND.catalogs],
      limit: TRANSCRIBE_FIND.limit,
    },
    { enabled: open, staleTime: 5 * 60_000, retry: 0 }
  );
  const [attempt, setAttempt] = useState(0);
  const enginesPending = door.status.state === "loading";
  const timedOut = useTimedOut(
    open && (enginesPending || waiting(tools)),
    attempt
  );
  return {
    view: voiceSetupView({
      managesProviders,
      engines: enginesRead(door.status, timedOut),
      tools: readOf(tools, timedOut),
    }),
    /** Ask the pod again as the list opens: a tool installed since shows at once. */
    refresh: door.refetch,
    retry: () => {
      setAttempt((n) => n + 1);
      door.refetch();
      void tools.refetch();
    },
  };
}

/** A computer tool's mark (rule ui-composition §1: state is a mark). */
const MARK: Record<ToolMark, { kind: StatusKind; label: VoiceSetupCopyKey }> = {
  connected: { kind: "healthy", label: "mark.connected" },
  installing: { kind: "stale", label: "mark.installing" },
  failed: { kind: "down", label: "mark.failed" },
};

const ENGINE_ICON: Record<SetupOption["engine"], LucideIcon> = {
  "your-provider": Cpu,
  "add-provider": Plus,
  "computer-tool": Laptop,
};

/** The door, and the list it opens. */
export function VoiceSetupPopover({
  variant,
  size = "md",
  isDisabled,
}: {
  /** `icon`: in the input, in the microphone's place. `button`: a section's action. */
  variant: "icon" | "button";
  size?: "sm" | "md";
  isDisabled?: boolean;
}) {
  const t = useT(VOICE_SETUP_CATALOGS);
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState<TranscribingPreset | null>(null);
  const setup = useVoiceSetup(open);
  const door = useRef<HTMLButtonElement | null>(null);
  // The add form opened as the list closed: the element focus came from is
  // gone, so its close gives focus back to the door, after the modal's own
  // restore (as the ⌘K bar does). Once a provider is added the door may give
  // way to the microphone; `returnFocus` then does nothing.
  const closeAdding = () => {
    setAdding(null);
    requestAnimationFrame(() => returnFocus(door.current));
  };

  const popover = (
    <Popover
      placement="bottom-end"
      isOpen={open}
      onOpenChange={(next) => {
        if (next) setup.refresh();
        setOpen(next);
      }}
    >
      <PopoverTrigger>
        {variant === "icon" ? (
          <Button
            ref={door}
            isIconOnly
            radius="full"
            variant="light"
            size={size}
            aria-label={t("setup.door")}
            data-voice-control="setup"
            isDisabled={isDisabled}
            className="shrink-0 text-foreground/45"
          >
            <Mic className="h-4 w-4" strokeWidth={2} aria-hidden />
          </Button>
        ) : (
          // A section's action: quiet, the page's one filled button is
          // its own (rule ui-composition §0.3, §7).
          <Button
            ref={door}
            size="sm"
            radius="md"
            variant="flat"
            data-voice-control="setup"
            startContent={<Mic className="h-3.5 w-3.5" aria-hidden />}
          >
            {t("setup.door")}
          </Button>
        )}
      </PopoverTrigger>
      <PopoverContent className="w-[min(24rem,calc(100vw-2rem))] items-stretch p-3">
        {(titleProps) => (
          <SetupList
            titleProps={titleProps}
            view={setup.view}
            onRetry={setup.retry}
            onAdd={(preset) => {
              setOpen(false);
              setAdding(preset);
            }}
            onLeave={() => setOpen(false)}
          />
        )}
      </PopoverContent>
    </Popover>
  );

  return (
    <>
      {variant === "icon" ? (
        // Named in a tooltip like the input's other icon controls (rule
        // ui-composition §10). On a wrapper: the popover's trigger takes the
        // button's ref, so a tooltip on the button would have no anchor.
        <Tooltip
          content={t("setup.door")}
          {...ICON_TIP}
          isDisabled={open || isDisabled}
        >
          <span className="inline-flex shrink-0">{popover}</span>
        </Tooltip>
      ) : (
        popover
      )}
      {adding ? (
        <AddProviderModal
          preset={adding}
          onClose={closeAdding}
          onAdded={() => {
            closeAdding();
            void queryClient.invalidateQueries({
              queryKey: VOICE_DOOR_QUERY_KEY,
            });
          }}
        />
      ) : null}
    </>
  );
}

/**
 * The Marketplace in the modal where the page has one: the link stays what
 * it is (new tab, copy address) and the plain click opens the modal, then
 * reads the door again once a tool was added. Without the modal (the ⌘K
 * cell sits outside it) the link goes to the Marketplace page.
 */
function useShowInModal(onLeave: () => void) {
  const market = useMarketplaceModal();
  return (e: ReactMouseEvent, request: MarketplaceModalRequest) => {
    if (!market || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0)
      return;
    e.preventDefault();
    onLeave();
    market.open({ ...request, invalidate: [VOICE_DOOR_QUERY_KEY] });
  };
}

function SetupList({
  titleProps,
  view,
  onRetry,
  onAdd,
  onLeave,
}: {
  /** The popover's title props: its dialog is named by the title. */
  titleProps?: DOMAttributes<HTMLElement>;
  view: VoiceSetupView;
  onRetry: () => void;
  onAdd: (preset: TranscribingPreset) => void;
  onLeave: () => void;
}) {
  const t = useT(VOICE_SETUP_CATALOGS);
  const words = t as (key: string, vars?: Record<string, string>) => string;
  const say = (w: SetupWords) => words(w.key, w.vars);
  const showInModal = useShowInModal(onLeave);
  return (
    <div className="flex flex-col gap-3" data-voice-setup={view.state}>
      <div className="flex flex-col gap-0.5 px-1">
        <p
          {...titleProps}
          className="text-[13.5px] font-medium text-foreground"
        >
          {t("setup.title")}
        </p>
        <p className="text-[12px] text-foreground/65">{t("setup.lead")}</p>
      </div>
      {view.state === "loading" ? (
        <p className="flex items-center gap-2 px-1 text-[12.5px] text-foreground/65">
          <Spinner size="sm" color="current" />
          {t("setup.loading")}
        </p>
      ) : view.state === "failed" ? (
        <div className="flex flex-wrap items-center gap-2 px-1">
          {/* Announced when it appears, as `ResourceRowError` does. */}
          <p role="alert" className="text-[12.5px] text-status-down">
            {t("setup.failed")}
          </p>
          <Button size="sm" variant="light" radius="md" onPress={onRetry}>
            {t("setup.retry")}
          </Button>
        </div>
      ) : view.state === "none" ? (
        <div className="flex flex-col items-start gap-2 px-1">
          <p className="text-[12.5px] text-foreground/80">{t("setup.none")}</p>
          <Button
            as={Link}
            href={view.installHref}
            size="sm"
            radius="md"
            variant="flat"
            onClick={(e: ReactMouseEvent) =>
              showInModal(e, { filter: { intent: TRANSCRIBE_INTENT } })
            }
            onPress={onLeave}
          >
            {t("setup.noneDoor")}
          </Button>
        </div>
      ) : (
        <>
          <ul className="-mx-1 flex flex-col divide-y divide-foreground/[0.05]">
            {view.options.map((option) => (
              <li key={option.id}>
                <OptionDoor
                  option={option}
                  say={say}
                  onAdd={onAdd}
                  onLeave={onLeave}
                />
              </li>
            ))}
          </ul>
          {view.toolsPending ? (
            <p className="flex items-center gap-2 px-1 text-[12px] text-foreground/65">
              <Spinner size="sm" color="current" />
              {t("setup.toolsPending")}
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}

/**
 * One engine: what it is, what pressing it leads to, where the audio goes.
 * Drawn here rather than as a `ResourceRow`: the privacy sentence must wrap,
 * and the row truncates its subline.
 */
function OptionDoor({
  option,
  say,
  onAdd,
  onLeave,
}: {
  option: SetupOption;
  say: (w: SetupWords) => string;
  onAdd: (preset: TranscribingPreset) => void;
  onLeave: () => void;
}) {
  const Icon = ENGINE_ICON[option.engine];
  const showInModal = useShowInModal(onLeave);
  const className =
    "flex w-full items-start gap-3 rounded-medium px-2 py-2.5 text-left transition-colors hover:bg-content2/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";
  const body = (
    <>
      <Icon
        className="mt-0.5 h-4 w-4 shrink-0 text-foreground/40"
        strokeWidth={2}
        aria-hidden
      />
      <span className="flex min-w-0 flex-col gap-1">
        <span className="flex flex-wrap items-center gap-2">
          <span className="text-[13px] font-medium text-foreground">
            {say(option.title)}
          </span>
          {option.mark ? (
            <StatusPill
              kind={MARK[option.mark].kind}
              label={say({ key: MARK[option.mark].label })}
            />
          ) : null}
        </span>
        <span className="text-[12px] text-foreground/80">
          {say(option.next)}
        </span>
        <span className="text-[11.5px] leading-snug text-foreground/65">
          {say(option.privacy)}
        </span>
        {option.caveat ? (
          <span className="text-[11.5px] leading-snug text-foreground/65">
            {say(option.caveat)}
          </span>
        ) : null}
      </span>
    </>
  );
  const action = option.action;
  if (action.kind === "add")
    return (
      <button
        type="button"
        data-voice-setup-option={option.id}
        className={className}
        onClick={() => onAdd(action.preset)}
      >
        {body}
      </button>
    );
  return (
    <Link
      href={action.href}
      data-voice-setup-option={option.id}
      className={className}
      onClick={(e) =>
        action.market ? showInModal(e, { entry: action.market }) : onLeave()
      }
    >
      {body}
    </Link>
  );
}
