"use client";

/**
 * The version chip on a document's page header: which version this is, in
 * the marks the version line draws (`version-marks.tsx`), and the ONE door
 * to its history. It says the state, not the word "History":
 *
 *   v2 with a flag      its release; then a dot per agent draft saved since
 *   No release yet      a first release can be made (only who may is invited)
 *   Draft               no release, and this reader cannot make one
 *   No version yet      nothing saved
 *   a pulsing ring      a change waits on the person
 *   a small dot         the page reads an older version (`reading`): a newer
 *                       release exists. The chip then names the release read.
 *
 * While the versions load, or when their read failed, it is a plain clock:
 * the panel says that failure, with its retry.
 *
 * It opens the time panel beside the page (docked from 1024 px, over the
 * page from 640 px: `BesideFromAddress`). Where nothing opens beside (a
 * window under 640 px, the person switched it off, no host), the same panel
 * opens in a sheet over the page, so the history is always one press away.
 * Reading or comparing a version closes the sheet: it lies over that page.
 */

import { useState } from "react";
import { Button } from "@heroui/react";
import { Flag, History } from "lucide-react";
import { trpc } from "../../../../lib/trpc";
import { useT } from "../../../../lib/i18n/locale-provider";
import { SM_UP, useMediaQuery } from "../../../../lib/use-media-query";
import { DetailDrawer } from "../../../(admin)/components/detail-drawer";
import { useBeside } from "../../beside/beside-host";
import { CATALOGS as BESIDE_CATALOGS } from "../../beside/copy";
import { pendingChangesInput } from "../proposed/proposed-changes-model";
import { TIME_CATALOGS } from "./copy";
import { TimePanel } from "./time-panel";
import { useDocumentVersions } from "./use-document-versions";
import {
  DraftGlyph,
  ReleaseGlyph,
  WaitingGlyph,
  releaseTitle,
} from "./version-marks";
import { chipState, readingOn } from "./versions-model";

/** Agent drafts drawn after the release before the chip stops counting. */
const CHIP_DRAFTS = 3;

export function VersionChip({
  documentId,
  reading = null,
}: {
  documentId: string;
  /** The past version the page reads (`VersionAddress.at`); null = none. */
  reading?: string | null;
}) {
  const door = useBeside();
  const t = useT(TIME_CATALOGS);
  const panelT = useT(BESIDE_CATALOGS);
  const fits = useMediaQuery(SM_UP);
  const [sheet, setSheet] = useState(false);
  // The object door's own read and the panel's own reads: one cache each.
  const waiting = trpc.proposals.list.useQuery(
    pendingChangesInput(documentId),
    { staleTime: 30_000 }
  );
  const versions = useDocumentVersions(documentId, null);

  const waits = (waiting.data?.items?.length ?? 0) > 0;
  const state = chipState(versions.model, versions.canRelease);
  const on = readingOn(versions.model, reading);
  const newer = on?.newer ?? null;
  // Which version THIS is: the release read, else where the document stands.
  const release =
    on?.release ?? (state.kind === "release" ? state.release : null);
  const drafts =
    state.kind === "release" && release === state.release ? state.drafts : [];
  const word =
    state.kind === "unread"
      ? null
      : state.kind === "release"
        ? t("chip.release", { n: (release ?? state.release).number })
        : t(`chip.${state.kind}`);
  // The visible words first, then what the marks say, then what it opens.
  const name = [
    word,
    release ? releaseTitle(release, t) : null,
    newer ? t("newer.exists", { n: newer.number }) : null,
    drafts.length > 0 ? t("chip.drafts") : null,
    waits ? t("door.waits") : null,
    t("door.title"),
  ]
    .filter(Boolean)
    .map((said) => said!.replace(/\.$/, ""))
    .join(". ");

  return (
    <>
      <Button
        size="sm"
        variant="light"
        radius="full"
        disableRipple
        data-version-chip={state.kind}
        data-version-waits={waits ? "" : undefined}
        aria-label={name}
        title={newer ? t("newer.exists", { n: newer.number }) : t("door.title")}
        // The flag and the pulse reach past the button's edge.
        className="min-w-0 gap-1.5 overflow-visible"
        onPress={() => {
          if (!door?.open("time", documentId)) setSheet(true);
        }}
      >
        {state.kind === "release" ? (
          <ReleaseGlyph>{word}</ReleaseGlyph>
        ) : (
          <>
            {state.kind === "unreleased" ? (
              <Flag aria-hidden className="h-3.5 w-3.5 text-foreground/65" />
            ) : (
              <History aria-hidden className="h-3.5 w-3.5 text-foreground/65" />
            )}
            {word}
          </>
        )}
        {drafts.length > 0 && (
          <span data-version-chip-drafts="" className="inline-flex gap-0.5">
            {drafts.slice(-CHIP_DRAFTS).map((d) => (
              <DraftGlyph key={d.id} kind={d.actor.kind} />
            ))}
          </span>
        )}
        {newer && (
          <span
            aria-hidden
            data-version-chip-newer={newer.id}
            className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary"
          />
        )}
        {waits && <WaitingGlyph />}
      </Button>
      <DetailDrawer
        isOpen={sheet}
        onClose={() => setSheet(false)}
        title={panelT("panel.time")}
        size={fits ? "sm" : "full"}
      >
        <TimePanel documentId={documentId} onLeave={() => setSheet(false)} />
      </DetailDrawer>
    </>
  );
}
