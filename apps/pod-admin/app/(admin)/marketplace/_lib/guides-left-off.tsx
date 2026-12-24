"use client";

/**
 * The guides an install or an update brought that are off, on its last step:
 * each one a door to its page, where it is read and turned on. The ones this
 * reader may not turn on are the pod's own sentence, without their names.
 */
import Link from "next/link";
import { objectDoorExit } from "../../../../lib/open-in";
import { useT } from "../../../../lib/i18n/locale-provider";
import type { InstalledGuides } from "./catalog-model";
import { en, fr } from "./install-copy";

const CATALOGS = { en, fr };

export function GuidesLeftOff({
  guidesOff,
}: {
  guidesOff: InstalledGuides | null | undefined;
}) {
  const t = useT(CATALOGS);
  if (!guidesOff) return null;
  const { guides, forOthers } = guidesOff;
  return (
    <div className="flex flex-col gap-1 text-[12.5px] text-foreground/75">
      {guides.length > 0 && (
        <>
          <p>{t("ready.guidesOff", { n: guides.length })}</p>
          <ul className="flex flex-col gap-0.5">
            {guides.map((g) => (
              <li key={g.id}>
                <Link
                  href={objectDoorExit({ kind: "skill", id: g.id }).href}
                  className="text-primary hover:underline"
                >
                  {g.name}
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
      {forOthers && <p>{forOthers}</p>}
    </div>
  );
}
