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
 * The send button is the page's one filled control.
 */

import { Button, Input } from "@heroui/react";
import { ArrowUp } from "lucide-react";
import type { KeyboardEvent } from "react";

import { useT } from "../../../lib/i18n/locale-provider";
import { useCommandBar } from "../command-bar/command-bar";
import { PROJECTS_HOME_CATALOGS } from "./copy";

export function HomePill() {
  const t = useT(PROJECTS_HOME_CATALOGS);
  const bar = useCommandBar();

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    // A key that confirms a composition (accents, CJK) is not a command.
    if (e.nativeEvent.isComposing) return;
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
          <Button
            isIconOnly
            radius="full"
            color="primary"
            variant="solid"
            aria-label={t("pill.send.search")}
            onPress={() => bar?.open()}
            className="h-11 w-11 min-w-11 shrink-0"
          >
            <ArrowUp className="h-4 w-4" strokeWidth={2.25} aria-hidden />
          </Button>
        }
        classNames={{
          inputWrapper:
            "h-14 bg-foreground/[0.04] pl-4 pr-1.5 shadow-none ring-1 ring-inset ring-foreground/10",
          input: "text-[15px]",
        }}
      />
    </section>
  );
}
