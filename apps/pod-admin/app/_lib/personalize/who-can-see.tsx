"use client";

/** Who can see what is shared, now: one line over Share's own sections. */

import { useT } from "../../../lib/i18n/locale-provider";
import { NO_PEOPLE, peopleCountOf } from "../object/share/page-people-model";
import type { ShareState } from "../object/share/share-menu";
import { PERSONALIZE_CATALOGS } from "./copy";
import { whoSees } from "./personalize-model";

export function WhoCanSee({
  share,
  workspaceId,
  spaceName,
}: {
  share: ShareState;
  /** The space it lives in; none: it is the person's own. */
  workspaceId: string | null;
  spaceName: string | null;
}) {
  const t = useT(PERSONALIZE_CATALOGS);
  const { audience, sure, people } = whoSees({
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
  return (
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
  );
}
