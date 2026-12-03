"use client";

/**
 * The Display page's frame (`display/layout.tsx`): ONE header, the "Needs
 * attention" strip (only when something needs it), then the tab strip, each
 * tab its own route (`display-tabs.ts`; a tab with parts lands on its first),
 * then the place's page, whose toolbar row ends with the part switch and the
 * gallery / list switch (`display-toolbar.tsx`). The look is
 * the console's: `PageHeader`, the underlined tabs of `UrlTabs`, a
 * `SectionCard` of `ResourceRow`s.
 */
import { AlertTriangle } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { navLabel } from "../../../../lib/console-nav";
import { useT } from "../../../../lib/i18n/locale-provider";
import { PageHeader, PageShell } from "../../components/page-header";
import { ResourceRow } from "../../components/resource-row";
import { SectionCard } from "../../components/section-card";
import { attentionStrip, type AttentionItem } from "./attention";
import { CATALOGS } from "./copy";
import {
  DISPLAY_TABS,
  activeDisplayTab,
  displayTabHref,
  displayTabLanding,
  type DisplayTabKey,
} from "./display-tabs";
import { useDisplayAttention } from "./use-display-attention";

export function DisplayFrame({ children }: { children: ReactNode }) {
  const t = useT(CATALOGS);
  const pathname = usePathname() ?? "";
  const strip = attentionStrip(useDisplayAttention());
  return (
    <PageShell>
      <PageHeader
        title={navLabel("display")}
        description={t("page.description")}
      />
      {strip && <AttentionStrip items={strip} />}
      <DisplayTabNav active={activeDisplayTab(pathname)} />
      <div className="pt-5">{children}</div>
    </PageShell>
  );
}

/** The strip: each item a row that opens the tab which fixes it. */
export function AttentionStrip({ items }: { items: AttentionItem[] }) {
  const t = useT(CATALOGS);
  const router = useRouter();
  return (
    <div className="mb-5">
      <SectionCard title={t("attention.title")}>
        <div className="-mx-2 divide-y divide-foreground/[0.05]">
          {items.map((item) => (
            <ResourceRow
              key={item.key}
              Icon={AlertTriangle}
              primary={item.text}
              status={{ kind: item.tone, label: item.mark }}
              onSelect={() => router.push(displayTabHref(item.tab, item.query))}
              wrap
            />
          ))}
        </div>
      </SectionCard>
    </div>
  );
}

/**
 * The tab strip: links, since each tab is a route (a tab is a place here,
 * unlike `UrlTabs`' views of one page), drawn as `UrlTabs` draws its tabs.
 */
export function DisplayTabNav({ active }: { active: DisplayTabKey | null }) {
  const t = useT(CATALOGS);
  return (
    <nav
      aria-label={t("tabs.label")}
      className="flex gap-4 overflow-x-auto border-b border-foreground/[0.05]"
    >
      {DISPLAY_TABS.map((tab) => {
        const selected = tab.key === active;
        return (
          <Link
            key={tab.key}
            href={displayTabLanding(tab.key)}
            aria-current={selected ? "page" : undefined}
            className={[
              "relative flex h-10 shrink-0 items-center px-1 text-[12.5px] font-medium",
              "rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
              selected
                ? "text-foreground after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-primary"
                : "text-foreground/65 hover:text-foreground",
            ].join(" ")}
          >
            {t(tab.label)}
          </Link>
        );
      })}
    </nav>
  );
}
