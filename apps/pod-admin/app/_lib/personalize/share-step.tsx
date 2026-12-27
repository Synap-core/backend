"use client";

/**
 * Share, inside the Page panel: what is shared (the page made here, or the
 * document as it is), who can see it now, then Share's own sections
 * (`ShareSections`, the ones the Share popover draws elsewhere).
 *
 * A page not made yet, or not with the settings on screen, is made from here
 * first: opening Share alone never makes one.
 *
 * SEAM: sharing a made page with ONE person by email is the exposure lane's
 * (pod document e586ce36, a `person` audience whose invited reader sees the
 * page only, never its source). Its section goes where
 * `share.person.later` is said.
 */

import { useEffect, useRef } from "react";
import { Radio, RadioGroup } from "@heroui/react";
import { useT } from "../../../lib/i18n/locale-provider";
import {
  ShareLiveRegion,
  ShareSections,
  currentShareLink,
  openShare,
  type ShareState,
} from "../object/share/share-menu";
import { PERSONALIZE_CATALOGS } from "./copy";
import {
  madeAsShown,
  whoSees,
  type PanelMove,
  type PanelState,
} from "./personalize-model";
import { SourceChangedNote } from "./source-changed-note";

export function ShareStep({
  state,
  onMove,
  documentId,
  workspaceId,
  spaceName,
  documentShare,
  pageShare,
}: {
  state: PanelState;
  onMove: (move: PanelMove) => void;
  documentId: string;
  /** The space both live in; none: the document is the person's own. */
  workspaceId: string | null;
  spaceName: string | null;
  documentShare: ShareState;
  /** The Share state of the page made here (`madeAsShown`). */
  pageShare: ShareState;
}) {
  const t = useT(PERSONALIZE_CATALOGS);
  const { sharing } = state;
  const made = madeAsShown(state);
  const share = sharing === "page" ? pageShare : documentShare;
  const exists = sharing === "document" || made !== null;

  // The sections ask the pod only once they show, and again for another page.
  const latest = useRef(share);
  latest.current = share;
  const pageId = made?.pageId ?? null;
  useEffect(() => {
    if (exists) openShare(latest.current);
  }, [exists, sharing, pageId]);

  const { audience, sure } = whoSees({
    exists,
    inSpace: workspaceId !== null,
    publicCopy: share.publicCopy?.view.kind ?? null,
  });
  const who =
    audience === "space" && spaceName
      ? t("share.who.spaceNamed", { space: spaceName })
      : t(`share.who.${audience}`);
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
      </p>
      {sharing === "document" ? (
        <ShareSections
          link={currentShareLink(`/open/document/${documentId}`)}
          audience="document"
          share={documentShare}
        />
      ) : made ? (
        <>
          <SourceChangedNote pageId={made.pageId} />
          <ShareLiveRegion share={pageShare} />
          <ShareSections
            link={currentShareLink(`/open/document/${made.pageId}`)}
            audience="page"
            share={pageShare}
          />
          <p className="type-meta text-foreground/65">
            {t("share.person.later")}
          </p>
        </>
      ) : (
        <p className="type-caption text-foreground/70">{t("share.notMade")}</p>
      )}
    </>
  );
}
