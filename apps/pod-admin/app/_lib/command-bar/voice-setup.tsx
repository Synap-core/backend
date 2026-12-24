"use client";

/**
 * Setting up dictation: the door the input draws in the microphone's place
 * when the pod cannot write down speech yet (`setupDoorShown`), and the same
 * door in the Dictation section of AI providers
 * (`(admin)/intelligence/_lib/dictation-section.tsx`).
 *
 * One door opens ONE list: what this viewer can set up now, each with what
 * happens to the audio (`voiceSetupView`; rule ui-composition §12), and the
 * pod's own speech engine with its state when it is switched on. It comes
 * with the status read the door already made. A provider option opens that
 * provider's page; an add option opens the existing add form, prefilled
 * (`AddProviderModal`). Once a provider is added, the status is asked again,
 * so the microphone appears without a reload. A read that has not answered
 * within `SETUP_READ_TIMEOUT_MS` is said as failed, with Try again: the list
 * never waits without end.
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
import { Cloud, Cpu, Mic, Plus, Server, type LucideIcon } from "lucide-react";
import Link from "next/link";
import {
  type DOMAttributes,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import type { DictationEngine } from "@synap-core/types/dictation";

import { useT } from "../../../lib/i18n/locale-provider";
import { useConsoleGate } from "../../(admin)/components/side-nav-role";
import { AddProviderModal } from "../../(admin)/intelligence/_lib/add-provider-modal";
import { StatusPill } from "../../(admin)/components/status-pill";
import { ICON_TIP, returnFocus } from "./command-bar-model";
import { useVoiceDoor, VOICE_DOOR_QUERY_KEY } from "./voice-door";
import { VOICE_SETUP_CATALOGS } from "./voice-setup-copy";
import {
  enginesRead,
  SETUP_READ_TIMEOUT_MS,
  voiceSetupView,
  type SetupOption,
  type SetupWords,
  type TranscribingPreset,
  type VoiceSetupView,
} from "./voice-setup-model";
import { ResourceRowError } from "../../(admin)/components/resource-row";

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
 * What this viewer can set up, from the door's own status read
 * (`useVoiceDoor`, asked again as the list opens so a change since shows).
 */
function useVoiceSetup(open: boolean) {
  // What the viewer may open (`useConsoleGate`), not the console they are
  // shown: an owner with operations off keeps the provider pages and doors.
  const managesProviders = useConsoleGate() === "admin";
  const { status, refetch } = useVoiceDoor();
  const [attempt, setAttempt] = useState(0);
  const timedOut = useTimedOut(open && status.state === "loading", attempt);
  return {
    view: voiceSetupView({
      managesProviders,
      engines: enginesRead(status, timedOut),
      cloudOff: status.state === "answered" && status.cloudOff,
    }),
    refresh: refetch,
    retry: () => {
      setAttempt((n) => n + 1);
      refetch();
    },
  };
}

const ENGINE_ICON: Record<SetupOption["engine"], LucideIcon> = {
  "your-provider": Cpu,
  "add-provider": Plus,
  "allow-cloud": Cloud,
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
  return (
    <div className="flex flex-col gap-3" data-voice-setup={view.state}>
      <div className="flex flex-col gap-0.5 px-1">
        <p {...titleProps} className="type-caption font-medium text-foreground">
          {t("setup.title")}
        </p>
        {view.state === "options" ? (
          <p className="type-meta text-foreground/65">{t("setup.lead")}</p>
        ) : null}
      </div>
      {view.state === "loading" ? (
        <p className="flex items-center gap-2 px-1 type-meta text-foreground/65">
          <Spinner size="sm" color="current" />
          {t("setup.loading")}
        </p>
      ) : view.state === "failed" ? (
        <div className="px-1">
          <ResourceRowError
            compact
            message={t("setup.failed")}
            onRetry={onRetry}
          />
        </div>
      ) : (
        <>
          {view.state === "none" ? (
            <p className="px-1 type-meta text-foreground/80">
              {t("setup.none")}
            </p>
          ) : (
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
          )}
          {view.podEngine ? (
            <PodEngine engine={view.podEngine} say={say} />
          ) : (
            <p className="px-1 type-meta text-foreground/65">
              {t("setup.podEngineOff")}
            </p>
          )}
        </>
      )}
    </div>
  );
}

/** One line of the list: what it is, what comes next, where the audio goes. */
function EngineLines({
  icon: Icon,
  title,
  mark,
  next,
  privacy,
}: {
  icon: LucideIcon;
  title: string;
  mark?: ReactNode;
  next?: string;
  privacy?: string;
}) {
  return (
    <>
      <Icon
        className="mt-0.5 h-4 w-4 shrink-0 text-foreground/40"
        strokeWidth={2}
        aria-hidden
      />
      <span className="flex min-w-0 flex-col gap-1">
        <span className="flex flex-wrap items-center gap-2">
          <span className="type-caption font-medium text-foreground">
            {title}
          </span>
          {mark}
        </span>
        {next ? (
          <span className="type-meta text-foreground/80">{next}</span>
        ) : null}
        {privacy ? (
          <span className="type-meta leading-snug text-foreground/65">
            {privacy}
          </span>
        ) : null}
      </span>
    </>
  );
}

/** The pod's own engine: shown with its state, never pressable. */
function PodEngine({
  engine,
  say,
}: {
  engine: DictationEngine;
  say: (w: SetupWords) => string;
}) {
  const ready = engine.state === "ready";
  return (
    <div
      className="flex items-start gap-3 px-1"
      data-dictation-engine={engine.id}
    >
      <EngineLines
        icon={Server}
        title={say({ key: "engines.pod" })}
        mark={
          <StatusPill
            kind={ready ? "healthy" : "down"}
            label={say({
              key: ready ? "engines.state.ready" : "engines.state.not-ready",
            })}
          />
        }
        next={
          engine.reason === "engine_down"
            ? say({ key: "engines.reason.engine_down" })
            : undefined
        }
        privacy={say({ key: "privacy.pod" })}
      />
    </div>
  );
}

/**
 * One option, pressable. Drawn here rather than as a `ResourceRow`: the
 * privacy sentence must wrap, and the row truncates its subline.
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
  const className =
    "flex w-full items-start gap-3 rounded-medium px-2 py-2.5 text-left transition-colors hover:bg-content2/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";
  const body = (
    <EngineLines
      icon={ENGINE_ICON[option.engine]}
      title={say(option.title)}
      next={say(option.next)}
      privacy={option.privacy && say(option.privacy)}
    />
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
      onClick={onLeave}
    >
      {body}
    </Link>
  );
}
