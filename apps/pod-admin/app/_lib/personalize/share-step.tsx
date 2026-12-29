"use client";

/**
 * Share, inside the Page panel: what is shared (the page, or the document as
 * it is), who can see it now, then Share's own sections (`ShareSections`, the
 * ones the Share popover draws elsewhere).
 *
 * Which pages exist, and which are public, is the POD's answer
 * (`documents.madePages`), never what this browser remembers: a page published
 * last week is still public after a reload, or once a setting moved, and its
 * Stop sharing is here. Pages of another template, or made by someone else,
 * that anyone can open are named with a door to each.
 *
 * A page not made yet is made from here first: opening Share alone never makes
 * one.
 *
 * A made page can also go to ONE person by email (`PagePeopleSection`): they
 * see the page only, never its source.
 */

import { useEffect, useRef } from "react";
import Link from "next/link";
import { Radio, RadioGroup } from "@heroui/react";
import { useT } from "../../../lib/i18n/locale-provider";
import { ResourceRowError } from "../../(admin)/components/resource-row";
import type { PageRecipe } from "../object/content/made-page";
import { NO_PEOPLE, peopleCountOf } from "../object/share/page-people-model";
import {
  ShareLiveRegion,
  ShareSections,
  currentShareLink,
  openShare,
  type ShareState,
} from "../object/share/share-menu";
import { PERSONALIZE_CATALOGS } from "./copy";
import {
  isAsShown,
  whoSees,
  type MadePage,
  type PanelMove,
  type PanelState,
} from "./personalize-model";
import { SourceChangedNote } from "./source-changed-note";
import { templateWord, typeWord } from "./words";

/** The pages made from the document, as the panel read them. */
export interface MadePagesRead {
  /** Null while read, or when the read failed. */
  pages: readonly MadePage[] | null;
  failed: boolean;
  retry: () => void;
}

/** Other public pages named before "and N more". */
const OTHERS_SHOWN = 5;

export function ShareStep({
  state,
  onMove,
  documentId,
  workspaceId,
  spaceName,
  documentShare,
  page,
  pageShare,
  made,
}: {
  state: PanelState;
  onMove: (move: PanelMove) => void;
  documentId: string;
  /** The space both live in; none: the document is the person's own. */
  workspaceId: string | null;
  spaceName: string | null;
  documentShare: ShareState;
  /** The page the recipe on screen makes (`pageOnScreen`), and its Share state. */
  page: { pageId: string; recipe: PageRecipe } | null;
  pageShare: ShareState;
  made: MadePagesRead;
}) {
  const t = useT(PERSONALIZE_CATALOGS);
  const { sharing } = state;
  const share = sharing === "page" ? pageShare : documentShare;
  const exists =
    sharing === "document" || page !== null ? true : made.pages ? false : null;

  // The sections ask the pod only once they show, and again for another page.
  const latest = useRef(share);
  latest.current = share;
  const pageId = page?.pageId ?? null;
  useEffect(() => {
    if (exists) openShare(latest.current);
  }, [exists, sharing, pageId]);

  const { audience, sure, people } = whoSees({
    exists,
    inSpace: workspaceId !== null,
    publicCopy: share.publicCopy?.view.kind ?? null,
    people: share.people ? peopleCountOf(share.people.read) : NO_PEOPLE,
  });
  const base =
    audience === "space" && spaceName
      ? t("share.who.spaceNamed", { space: spaceName })
      : t(`share.who.${audience}`);
  const who =
    people.joined > 0
      ? t("share.who.andPeople", { who: base, n: people.joined })
      : base;
  const named =
    page?.recipe.settings.byline === true ||
    page?.recipe.settings.cover === "byline";
  return (
    <>
      <RadioGroup
        size="sm"
        label={t("share.what")}
        value={sharing}
        onValueChange={(v) =>
          onMove({ do: "sharing", sharing: v === "page" ? "page" : "document" })
        }
      >
        <Radio value="page">{t(`share.what.${state.type}`)}</Radio>
        <Radio value="document">{t("share.what.document")}</Radio>
      </RadioGroup>
      <p
        className="type-meta rounded-xl bg-foreground/[0.04] p-3 text-foreground/65"
        role="status"
        data-share-who={audience}
      >
        {t("share.who")}
        <span className="block text-foreground">
          {sure ? who : t("share.who.unsure", { who })}
        </span>
        {people.invited > 0 && (
          <span className="block" data-share-invited="">
            {t("share.who.invited", { n: people.invited })}
          </span>
        )}
      </p>
      {made.failed && (
        <ResourceRowError
          compact
          message={t("share.pages.failed")}
          onRetry={made.retry}
        />
      )}
      {sharing === "document" ? (
        <ShareSections
          link={currentShareLink(`/open/document/${documentId}`)}
          audience="document"
          share={documentShare}
        />
      ) : page ? (
        <>
          {!isAsShown(page, state) && (
            <p className="type-caption text-foreground/70">
              {t("share.older")}
            </p>
          )}
          {/* Other settings: "Make it again", in the foot, reads the text
              again too, so it is the one button for both. */}
          <SourceChangedNote
            pageId={page.pageId}
            canRegenerate={isAsShown(page, state)}
          />
          <ShareLiveRegion share={pageShare} />
          <ShareSections
            link={currentShareLink(`/open/document/${page.pageId}`)}
            audience="page"
            share={pageShare}
            publicNote={
              <p className="type-meta pt-2 text-foreground/65">
                {t(named ? "share.named.on" : "share.named.off")}
              </p>
            }
          />
        </>
      ) : (
        <p className="type-caption text-foreground/70">{t("share.notMade")}</p>
      )}
      <OtherPublicPages pages={made.pages ?? []} except={pageId} />
    </>
  );
}

/** Every other page of this document anyone can open: a door to each, where it is stopped. */
function OtherPublicPages({
  pages,
  except,
}: {
  pages: readonly MadePage[];
  except: string | null;
}) {
  const t = useT(PERSONALIZE_CATALOGS);
  const others = pages.filter((p) => p.pageId !== except);
  const live = others.filter((p) => p.public === "live");
  const unknown = others.some((p) => p.public === "unknown");
  if (live.length === 0 && !unknown) return null;
  return (
    <div className="type-meta flex flex-col gap-1 border-t border-foreground/[0.06] pt-4 text-foreground/65">
      {live.length > 0 && (
        <>
          <span>{t("share.others")}</span>
          <ul className="flex flex-col gap-1" data-other-public-pages="">
            {live.slice(0, OTHERS_SHOWN).map((p) => (
              <li key={p.pageId}>
                <Link
                  href={`/open/document/${p.pageId}`}
                  className="text-foreground underline-offset-2 hover:underline"
                >
                  {typeWord(t, p.recipe.type)} ·{" "}
                  {templateWord(t, p.recipe.template)}
                </Link>
              </li>
            ))}
          </ul>
          {live.length > OTHERS_SHOWN && (
            <span>
              {t("share.others.more", { n: live.length - OTHERS_SHOWN })}
            </span>
          )}
        </>
      )}
      {unknown && <span>{t("share.others.unknown")}</span>}
    </div>
  );
}
