"use client";

/**
 * A section's own page (decision 8ec6b558): the door to the pages its
 * sidebar arrow lists, one card each, with a line saying what the page is
 * for. Data, Engine, People and agents, Rules and access and Pod have one;
 * a section that lands on a page of the table (Spaces, Apps…) does not.
 *
 * The cards are the section's pages as `navFor` gives them to this viewer:
 * the same list, in the same order, as the sidebar, never a second one.
 * What needs you, the state of each page and what comes next join this page
 * with the shared section dashboard (plan Lane B).
 */

import { resolveObjectNounPlural } from "@synap-core/types/vocabulary";

import {
  navSection,
  sectionFor,
  type NavItem,
  type NavSectionId,
} from "../../../lib/console-nav";
import { useConsoleLocale, useT } from "../../../lib/i18n/locale-provider";
import { en as shellEn, fr as shellFr } from "./copy";
import { GALLERY_GRID, GalleryCard } from "./gallery-card";
import { NAV_ICONS } from "./nav-icons";
import { PageHeader, PageShell } from "./page-header";
import { en, fr } from "./section-hub-copy";
import { useConsoleRole } from "./side-nav-role";

const CATALOGS = { en, fr };
const SHELL_CATALOGS = { en: shellEn, fr: shellFr };

/** The sections that have a page of their own (no `landing`). */
export type HubSectionId = Extract<
  NavSectionId,
  "data" | "engine" | "people" | "governance" | "pod"
>;

export function SectionHub({ id }: { id: HubSectionId }) {
  const role = useConsoleRole();
  const locale = useConsoleLocale();
  const t = useT(CATALOGS);
  const ts = useT(SHELL_CATALOGS);
  const pages = sectionFor(navSection(id), role)?.pages ?? [];
  const title = ts(`nav.section.${id}`);
  const pageName = (item: NavItem) =>
    item.kind
      ? resolveObjectNounPlural(item.kind, locale)
      : ts(`nav.page.${item.id}` as keyof typeof shellEn);

  return (
    <PageShell>
      <PageHeader title={title} description={t(`about.${id}`)} />
      {pages.length === 0 ? (
        // Only reachable in an admin's member preview: the proxy refuses a
        // member this page. Say so rather than draw an empty grid.
        <p className="text-[13px] text-foreground/65">
          {t("empty.member", { section: title })}
        </p>
      ) : (
        <ul
          aria-label={t("list.label", { section: title })}
          className={GALLERY_GRID}
        >
          {pages.map((page) => (
            <li key={page.id} className="flex flex-col">
              <GalleryCard
                href={page.href}
                Icon={NAV_ICONS[page.icon]}
                title={pageName(page)}
                description={t(`page.${page.id}` as keyof typeof en)}
              />
            </li>
          ))}
        </ul>
      )}
    </PageShell>
  );
}
