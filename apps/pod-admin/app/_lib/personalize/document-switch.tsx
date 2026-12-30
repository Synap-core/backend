"use client";

/**
 * The document switch (founder, 30 Dec 2026: "we should be able to switch
 * between the slide (or page) & the underlying doc"): on a text document and
 * on every page or slides made from it, ONE button that names which one is
 * open. Its menu holds the document, then each page made from it, the open
 * one marked, and nothing else leads from one to the other.
 *
 *   at rest   the word of what is open (Document, Page, Slides); its pages are
 *             read when the menu opens, never before (`documents.madePages`)
 *   going     by code, so whoever holds unsaved work is asked (`leaveBy`)
 *   no page   it offers to make one, in the Page panel (`onMake`)
 *
 * Which pages can be UPDATED is the Page panel's (`page-panel.tsx`).
 */

import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
} from "@heroui/react";
import { Check, ChevronDown } from "lucide-react";
import { resolveActionLabel } from "@synap-core/types/vocabulary";
import { trpc } from "../../../lib/trpc";
import { useConsoleLocale, useT } from "../../../lib/i18n/locale-provider";
import { leaveBy } from "../object/content/leave-holds";
import type { PageRecipe } from "../object/content/made-page";
import { PERSONALIZE_CATALOGS } from "./copy";
import { pageName, typeWord, usePageLine } from "./words";

/** Pages listed before "Show all". */
const PAGES_SHOWN = 5;

export interface DocumentSwitchProps {
  /** The text document the others are made from. */
  document: { id: string; title: string };
  /** The page that is open; none: the document itself is. */
  page?: { id: string; recipe: PageRecipe };
  /** Opens the Page panel; none where the panel is not at hand. */
  onMake?: () => void;
}

interface Row {
  key: string;
  name: string;
  line?: string;
  /** The one that is open. */
  here?: boolean;
  go?: () => void;
  /** It acts in the menu, which stays open. */
  stays?: boolean;
}

export function DocumentSwitch({
  document,
  page,
  onMake,
}: DocumentSwitchProps) {
  const t = useT(PERSONALIZE_CATALOGS);
  const locale = useConsoleLocale();
  const lineOf = usePageLine();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  // Asked again each time: somebody may have made one since.
  const read = trpc.documents.madePages.useQuery(
    { documentId: document.id },
    { enabled: open, retry: false, staleTime: 0 }
  );
  const to = (id: string) => () =>
    leaveBy(() => router.push(`/open/document/${id}`));

  const pages = read.data?.pages ?? [];
  // The open page is always there, wherever it stands among them.
  const shown = all
    ? pages
    : pages.filter((p, i) => i < PAGES_SHOWN || p.pageId === page?.id);
  const rows: Row[] = [
    {
      key: "document",
      name: t("switch.document"),
      line: document.title,
      ...(page ? { go: to(document.id) } : { here: true }),
    },
  ];
  if (page && !pages.some((p) => p.pageId === page.id))
    rows.push({ key: page.id, name: pageName(t, page.recipe), here: true });
  for (const p of shown)
    rows.push({
      key: p.pageId,
      name: pageName(t, p.recipe),
      line: lineOf(p),
      ...(p.pageId === page?.id ? { here: true } : { go: to(p.pageId) }),
    });
  if (read.isError)
    rows.push(
      { key: "failed", name: t("start.failed") },
      {
        key: "retry",
        name: resolveActionLabel("retry", "imperative", locale),
        go: () => void read.refetch(),
        stays: true,
      }
    );
  else if (!read.data) rows.push({ key: "reading", name: t("switch.reading") });
  else if (shown.length < pages.length)
    rows.push({
      key: "all",
      name: t("start.all", { n: pages.length }),
      go: () => setAll(true),
      stays: true,
    });
  else if (read.data.truncated)
    rows.push({ key: "more", name: t("switch.more", { n: pages.length }) });
  else if (pages.length === 0 && !page)
    rows.push(
      onMake
        ? { key: "make", name: t("switch.make"), go: onMake }
        : { key: "none", name: t("switch.none") }
    );

  const current = page ? typeWord(t, page.recipe.type) : t("switch.document");
  return (
    <Dropdown
      placement="bottom-start"
      isOpen={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setAll(false);
      }}
    >
      <DropdownTrigger>
        <Button
          size="sm"
          variant="flat"
          radius="md"
          className="shrink-0 gap-1 px-2.5"
          aria-label={t("switch.aria", { current })}
          endContent={<ChevronDown aria-hidden className="h-3.5 w-3.5" />}
          data-document-switch=""
        >
          {current}
        </Button>
      </DropdownTrigger>
      <DropdownMenu
        aria-label={t("switch.menu")}
        disabledKeys={rows.filter((r) => !r.go && !r.here).map((r) => r.key)}
        onAction={(key) => rows.find((r) => r.key === key)?.go?.()}
        className="max-h-[70dvh] w-[min(86vw,340px)] overflow-y-auto"
      >
        {/* Elements, not `items`: HeroUI reads `closeOnSelect` off them. */}
        {rows.map((row) => (
          <DropdownItem
            key={row.key}
            textValue={row.name}
            description={row.line}
            closeOnSelect={!row.stays}
            startContent={
              <span
                aria-hidden
                className="flex h-4 w-4 shrink-0 items-center justify-center"
              >
                {row.here && <Check className="h-3.5 w-3.5 text-primary" />}
              </span>
            }
          >
            {row.name}
            {row.here && <span className="sr-only">, {t("switch.here")}</span>}
          </DropdownItem>
        ))}
      </DropdownMenu>
    </Dropdown>
  );
}
