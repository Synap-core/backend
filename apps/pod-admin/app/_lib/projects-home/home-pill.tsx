"use client";

/**
 * Home's pill (mockup "Home D2"): the pod's search, typed on the page. It is
 * the SAME search as the ⌘K bar (`usePodSearch`, `SearchRow`: one set of
 * reads, one result list, one row), drawn inline: the first rows under the
 * pill, Enter opens the highlighted one (the first by default), and "Show all
 * results" hands what was typed to the bar itself.
 *
 * Day one it only FINDS. Attaching, dictating and starting work from what was
 * typed are the next lane's: none of their controls is drawn until it works.
 * The seam is the command bar (`CommandBarProvider`'s `bar` slot and
 * `open(query)`): what the bar learns to do, the pill hands over to.
 *
 * The send button is the page's one filled control.
 */

import { Button, Input } from "@heroui/react";
import { ArrowUp } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState, type KeyboardEvent } from "react";

import { useT } from "../../../lib/i18n/locale-provider";
import {
  SearchRow,
  usePodSearch,
  type SearchResult,
} from "../../(admin)/components/search-modal";
import { useCommandBar } from "../command-bar/command-bar";
import { PROJECTS_HOME_CATALOGS } from "./copy";
import { pillMove, pillRows } from "./projects-home-model";

export function HomePill() {
  const t = useT(PROJECTS_HOME_CATALOGS);
  const router = useRouter();
  const bar = useCommandBar();
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);
  const listboxId = useId();
  const optionId = (idx: number) => `${listboxId}-option-${idx}`;

  const typed = query.trim();
  const active = typed.length > 0;
  const search = usePodSearch({ active, query });
  const { shown, more } = pillRows(search.results);

  useEffect(() => {
    if (activeIdx >= shown.length) setActiveIdx(0);
  }, [shown.length, activeIdx]);

  function open(r: SearchResult) {
    router.push(r.href);
  }

  /** The send button and Enter: the highlighted row, else the bar itself. */
  function submit() {
    const r = shown[activeIdx];
    if (r) open(r);
    else bar?.open(typed);
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    // A key that confirms a composition (accents, CJK) is not a command.
    if (e.nativeEvent.isComposing) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIdx((i) => pillMove(i, e.key as "ArrowDown", shown.length));
    } else if (e.key === "Enter") {
      e.preventDefault();
      submit();
    } else if (e.key === "Escape" && query) {
      e.preventDefault();
      setQuery("");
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
        value={query}
        onValueChange={(next) => {
          setQuery(next);
          // New words, new rows: Enter opens the first again.
          setActiveIdx(0);
        }}
        onKeyDown={onKeyDown}
        role="combobox"
        aria-expanded={active}
        aria-controls={active && shown.length > 0 ? listboxId : undefined}
        aria-autocomplete="list"
        aria-activedescendant={
          active && shown.length > 0 ? optionId(activeIdx) : undefined
        }
        endContent={
          <Button
            isIconOnly
            radius="full"
            color="primary"
            aria-label={
              shown.length > 0 ? t("pill.send.open") : t("pill.send.search")
            }
            onPress={submit}
            className="h-11 w-11 min-w-11 shrink-0"
          >
            <ArrowUp className="h-4 w-4" strokeWidth={2.25} aria-hidden />
          </Button>
        }
        classNames={{
          inputWrapper:
            "h-14 bg-foreground/[0.04] pl-6 pr-1.5 shadow-none ring-1 ring-inset ring-foreground/10",
          input: "text-[15px]",
        }}
      />

      {active && (
        <div className="overflow-hidden rounded-2xl bg-foreground/[0.04] ring-1 ring-inset ring-foreground/10">
          {shown.length === 0 ? (
            <p
              role="status"
              className="px-4 py-5 text-[12.5px] text-foreground/65"
            >
              {search.searching ? t("pill.searching") : t("pill.none")}
            </p>
          ) : (
            <div
              id={listboxId}
              role="listbox"
              aria-label={t("pill.results")}
              className="p-2"
            >
              {shown.map((r, idx) => (
                <SearchRow
                  key={`${r.category}-${r.id}`}
                  id={optionId(idx)}
                  result={r}
                  active={idx === activeIdx}
                  onSelect={open}
                  onHover={() => setActiveIdx(idx)}
                />
              ))}
            </div>
          )}

          {search.findFailed && (
            <div
              role="status"
              className="flex items-center justify-between gap-3 border-t border-foreground/[0.06] px-4 py-2 text-[12px] text-status-down"
            >
              <span>
                {search.findErrored
                  ? t("pill.failed")
                  : t("pill.failedSome", {
                      names: search.failedFind.join(", "),
                    })}
              </span>
              <Button
                size="sm"
                variant="flat"
                radius="md"
                onPress={search.retryFind}
              >
                {t("retry")}
              </Button>
            </div>
          )}

          {more && bar && (
            <div className="border-t border-foreground/[0.06] px-2 py-1.5">
              <Button
                size="sm"
                variant="light"
                radius="md"
                onPress={() => bar.open(typed)}
                className="text-[12.5px] text-foreground/80"
              >
                {t("pill.showAll", { query: typed })}
              </Button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
