"use client";

/**
 * Home's pill (mockup "Home D2", prototype b97e1bc4 tab "7 On Home"): the
 * pod's ONE input, drawn on the page. It holds no results of its own: it is
 * the doorway to the SAME floating ⌘K panel the chord opens
 * (`useCommandBar().open`, the one way the bar is opened).
 *
 * Typing the first character opens the panel with the words so far; Enter and
 * the send button open it with what is typed; a click on the empty pill opens
 * it empty. Focus moves into the panel, and Escape there returns it to the
 * pill (the bar remembers the element focused when it opened). The pill keeps
 * no words: they live in the panel.
 *
 * The send button is the page's one filled control, except while the "Get set
 * up" card holds it (`quiet`). When the pod can write
 * speech down (the same door as the bar's), a microphone sits beside it: the
 * words it hears open the panel exactly as typed words do. Without that door
 * the pill draws no microphone, or the setup door when there is none yet.
 */

import { Button, Input } from "@heroui/react";
import { ArrowUp } from "lucide-react";
import type { KeyboardEvent } from "react";

import { useT } from "../../../lib/i18n/locale-provider";
import { useCommandBar } from "../command-bar/command-bar";
import { COMMAND_BAR_CATALOGS } from "../command-bar/copy";
import {
  useDictation,
  VoiceControl,
  VoiceMark,
} from "../command-bar/input-extras";
import { PROJECTS_HOME_CATALOGS } from "./copy";

export function HomePill({ quiet = false }: { quiet?: boolean }) {
  const t = useT(PROJECTS_HOME_CATALOGS);
  const tBar = useT(COMMAND_BAR_CATALOGS) as (
    key: string,
    vars?: Record<string, string>
  ) => string;
  const bar = useCommandBar();
  // The words heard open the panel with them, as a typed first character does.
  const voice = useDictation({ onText: (said) => bar?.open(said) });

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    // A key that confirms a composition (accents, CJK) is not a command.
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Escape" && voice.phase !== "idle") {
      e.preventDefault();
      voice.cancel();
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      bar?.open();
    }
  }

  return (
    <section aria-label={t("pill.label")} className="flex flex-col gap-2">
      <Input
        size="lg"
        radius="full"
        variant="flat"
        placeholder={t("pill.placeholder")}
        aria-label={t("pill.label")}
        aria-haspopup="dialog"
        // Never holds words: the first character goes to the panel.
        value=""
        onValueChange={(next) => {
          if (next) bar?.open(next);
        }}
        onClick={() => bar?.open()}
        onKeyDown={onKeyDown}
        endContent={
          <div className="flex shrink-0 items-center gap-1">
            <VoiceMark voice={voice} />
            <VoiceControl voice={voice} />
            <Button
              isIconOnly
              radius="full"
              color={quiet ? "default" : "primary"}
              variant={quiet ? "flat" : "solid"}
              aria-label={t("pill.send.search")}
              onPress={() => bar?.open()}
              className="h-11 w-11 min-w-11 shrink-0"
            >
              <ArrowUp className="h-4 w-4" strokeWidth={2.25} aria-hidden />
            </Button>
          </div>
        }
        classNames={{
          inputWrapper:
            "h-14 bg-foreground/[0.04] pl-4 pr-1.5 shadow-none ring-1 ring-inset ring-foreground/10",
          input: "type-body",
        }}
      />
      {voice.problem && (
        <p role="status" className="type-meta px-4 text-status-down">
          {tBar(voice.problem.key, voice.problem.vars)}
        </p>
      )}
    </section>
  );
}
