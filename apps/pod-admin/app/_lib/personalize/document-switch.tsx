"use client";

/**
 * The document switch (founder, 30 Dec 2026: "we should be able to switch
 * between the slide (or page) & the underlying doc"): on a text document and
 * on every page or slides made from it, ONE control in two parts, the open
 * side marked.
 *
 *   Document   the text document, one press away
 *   Page or    the page last opened, else the newest, one press away, named by
 *   Slides     its kind; its chevron, only when there are several, lists them
 *   no page    "Make a page or slides", in the Page panel (`onMake`)
 *
 * Each is a link (a new tab, its address); a plain press asks whoever holds
 * unsaved work first (`leaveBy`). One
 * tab stop: the arrows move between the parts, Enter opens (a toolbar).
 * Which pages can be UPDATED is the Page panel's (`page-panel.tsx`).
 */

import {
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent,
} from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
} from "@heroui/react";
import { Check, ChevronDown, Plus } from "lucide-react";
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

/** The page of a document this person opened last, in this browser. */
const lastKey = (documentId: string) => `synap:document-page:${documentId}`;
function lastOpened(documentId: string): string | null {
  // empty-ok: a private window may refuse its storage; the newest page is offered
  try {
    return window.localStorage.getItem(lastKey(documentId));
  } catch {
    return null;
  }
}
function rememberOpened(documentId: string, pageId: string) {
  // empty-ok: the same refusal; nothing is lost but the memory of it
  try {
    window.localStorage.setItem(lastKey(documentId), pageId);
  } catch {
    // Not remembered.
  }
}

const pathOf = (id: string) => `/open/document/${id}`;

/**
 * A link to one of them. A plain press goes by code, once nobody holds the
 * person (`leaveBy`); any other (a new tab, a middle click) is the browser's.
 * `textValue` is the menu's own word for a row, never an attribute.
 */
function SwitchLink({
  href,
  onClick,
  textValue: _textValue,
  ...props
}: Omit<ComponentProps<typeof Link>, "href"> & {
  href: string;
  textValue?: string;
}) {
  const router = useRouter();
  return (
    <Link
      {...props}
      href={href}
      onClick={(e) => {
        onClick?.(e);
        if (e.defaultPrevented || e.button !== 0) return;
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        leaveBy(() => router.push(href));
      }}
    />
  );
}

interface Row {
  key: string;
  name: string;
  line?: string;
  /** The one that is open. */
  here?: boolean;
  href?: string;
  go?: () => void;
  /** It acts in the menu, which stays open. */
  stays?: boolean;
}

type Part = "document" | "page" | "list";

export function DocumentSwitch({
  document,
  page,
  onMake,
}: DocumentSwitchProps) {
  const t = useT(PERSONALIZE_CATALOGS);
  const locale = useConsoleLocale();
  const lineOf = usePageLine();
  const [all, setAll] = useState(false);
  const bar = useRef<HTMLDivElement>(null);
  const [stop, setStop] = useState<Part>(page ? "page" : "document");
  const [listed, setListed] = useState(false);
  // One light query, beside the document and never before it: the text is
  // drawn whatever it answers. Who can open each page is asked with the list.
  const read = trpc.documents.madePages.useQuery(
    { documentId: document.id, names: true },
    { retry: false }
  );
  const full = trpc.documents.madePages.useQuery(
    { documentId: document.id },
    { enabled: listed, retry: false, staleTime: 0 }
  );
  const pageId = page?.id;
  useEffect(() => {
    if (pageId) rememberOpened(document.id, pageId);
  }, [document.id, pageId]);

  // The newer answer: the full one is not read again once the list is closed,
  // and a page may have been made since.
  const fullIsNewer =
    full.data !== undefined && !(read.dataUpdatedAt > full.dataUpdatedAt);
  const known = fullIsNewer ? full.data : read.data;
  const pages = known?.pages ?? [];
  const last = page || pages.length === 0 ? null : lastOpened(document.id);
  /** What the right part leads to, from the document. */
  const next = pages.find((p) => p.pageId === last) ?? pages[0];
  const failed = read.isError && !known;
  const several = pages.length > 1 || failed;

  // The open page is always there, wherever it stands among them.
  const shown = all
    ? pages
    : pages.filter((p, i) => i < PAGES_SHOWN || p.pageId === page?.id);
  const rows: Row[] = shown.map((p) => ({
    key: p.pageId,
    name: pageName(t, p.recipe),
    // Not asked yet is not "not checked": it says nothing until it is known.
    line: lineOf(fullIsNewer || full.isError ? p : { ...p, public: "off" }),
    ...(p.pageId === page?.id ? { here: true } : { href: pathOf(p.pageId) }),
  }));
  if (failed)
    rows.push(
      { key: "failed", name: t("start.failed") },
      {
        key: "retry",
        name: resolveActionLabel("retry", "imperative", locale),
        go: () => void read.refetch(),
        stays: true,
      }
    );
  else if (shown.length < pages.length)
    rows.push({
      key: "all",
      name: t("start.all", { n: pages.length }),
      go: () => setAll(true),
      stays: true,
    });
  else if (known?.truncated)
    rows.push({ key: "more", name: t("switch.more", { n: pages.length }) });
  if (onMake) rows.push({ key: "make", name: t("switch.make"), go: onMake });

  const open = page?.recipe ?? next?.recipe;
  const makes = !open && !failed && known && onMake;
  // Beside another page there is no panel to make one in: with no page, the
  // document has nothing to switch to.
  if (!open && !failed && !onMake) return null;

  const onKeyDown = (e: KeyboardEvent) => {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    const parts = [
      ...(bar.current?.querySelectorAll<HTMLElement>("[data-part]") ?? []),
    ];
    const at = parts.findIndex((p) => p === e.target);
    if (!step || at < 0) return;
    e.preventDefault();
    e.stopPropagation();
    parts[(at + step + parts.length) % parts.length]!.focus();
  };
  // The one tab stop is always a part that is there: the chevron leaves when
  // Try again finds one page or none.
  const here: Part = page ? "page" : "document";
  const there: Record<Part, boolean> = {
    document: true,
    page: Boolean(open || makes),
    list: several,
  };
  const tabStop = there[stop] ? stop : here;
  const box = "h-7 min-w-0 shrink-0 gap-1 px-2";
  const button = (name: Part) => ({
    size: "sm" as const,
    variant: "light" as const,
    radius: "sm" as const,
    "data-part": name,
    excludeFromTabOrder: tabStop !== name,
    onFocus: () => setStop(name),
    className: `${box} ${
      name === here
        ? "bg-foreground/[0.08] font-medium text-foreground ring-1 ring-inset ring-foreground/15"
        : "text-foreground/65"
    }`,
  });
  const link = (name: Part) => ({
    "data-part": name,
    tabIndex: tabStop === name ? 0 : -1,
    onFocus: () => setStop(name),
    className: `${box} inline-flex items-center rounded-small text-tiny text-foreground/65 transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus motion-reduce:transition-none`,
  });
  // Its own name too: beside a page, the bar's title is the page's.
  const named = {
    title: document.title,
    "aria-label": `${t("switch.document")} · ${document.title}`,
  };
  const mark = <Check aria-hidden className="h-3.5 w-3.5" />;

  return (
    <div
      ref={bar}
      role="toolbar"
      aria-label={t("switch.menu")}
      onKeyDownCapture={onKeyDown}
      className="flex shrink-0 items-center gap-0.5 rounded-lg bg-foreground/[0.04] p-0.5"
      data-document-switch=""
    >
      {page ? (
        <SwitchLink {...link("document")} {...named} href={pathOf(document.id)}>
          {t("switch.document")}
        </SwitchLink>
      ) : (
        <Button
          {...button("document")}
          {...named}
          aria-current="page"
          startContent={mark}
        >
          {t("switch.document")}
        </Button>
      )}
      {page ? (
        <Button
          {...button("page")}
          aria-current="page"
          aria-label={pageName(t, page.recipe)}
          startContent={mark}
        >
          {typeWord(t, page.recipe.type)}
        </Button>
      ) : (
        next && (
          <SwitchLink
            {...link("page")}
            aria-label={pageName(t, next.recipe)}
            href={pathOf(next.pageId)}
          >
            {typeWord(t, next.recipe.type)}
          </SwitchLink>
        )
      )}
      {makes && (
        <Button
          {...button("page")}
          startContent={<Plus aria-hidden className="h-3.5 w-3.5" />}
          onPress={onMake}
        >
          {t("switch.make")}
        </Button>
      )}
      {!open && read.isLoading && (
        <span
          role="status"
          aria-label={t("switch.reading")}
          className="h-5 w-14 animate-pulse rounded bg-foreground/[0.06] motion-reduce:animate-none"
        />
      )}
      {several && (
        <Dropdown
          placement="bottom-end"
          onOpenChange={(opens) => {
            // Asked again each time: somebody may have made one since.
            setListed(opens);
            if (opens) setAll(false);
          }}
        >
          <DropdownTrigger>
            <Button
              {...button("list")}
              isIconOnly
              aria-label={t("switch.list")}
            >
              <ChevronDown aria-hidden className="h-3.5 w-3.5" />
            </Button>
          </DropdownTrigger>
          <DropdownMenu
            aria-label={t("switch.list")}
            disabledKeys={rows
              .filter((r) => !r.go && !r.href && !r.here)
              .map((r) => r.key)}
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
                {...(row.href ? { as: SwitchLink, href: row.href } : {})}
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
                {row.here && (
                  <span className="sr-only">, {t("switch.here")}</span>
                )}
              </DropdownItem>
            ))}
          </DropdownMenu>
        </Dropdown>
      )}
    </div>
  );
}
