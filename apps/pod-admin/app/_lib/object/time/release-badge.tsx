"use client";

/**
 * The document's release mark on its page header (versions plan b24e4f1a,
 * Track 2 slice 4): "Released: 2" once a release exists, with "newer
 * revisions" when saved drafts came after it. Said in words, never a colour
 * alone. It is a door: it opens that release on this page, read-only.
 *
 * Nothing while the versions load, when their read failed (the time panel
 * says that, with its retry) or before the first release: the header keeps
 * no empty slot. The reads are the time panel's own (one cache).
 */

import { Button } from "@heroui/react";
import { Flag } from "lucide-react";
import { useT } from "../../../../lib/i18n/locale-provider";
import { TIME_CATALOGS } from "./copy";
import { useDocumentVersions } from "./use-document-versions";
import { useVersionAddress } from "./use-version-address";

export function ReleaseBadge({ documentId }: { documentId: string }) {
  const t = useT(TIME_CATALOGS);
  const { model } = useDocumentVersions(documentId, null);
  const { address, go } = useVersionAddress();
  if (model.status !== "ok" || !model.current) return null;
  const { current, newerThanCurrent } = model;
  const reading = address.at === current.id && address.compare === null;
  return (
    <Button
      size="sm"
      variant="light"
      radius="full"
      data-release-badge={current.number}
      data-release-newer={newerThanCurrent ? "" : undefined}
      aria-current={reading ? "page" : undefined}
      title={
        newerThanCurrent
          ? t("badge.titleNewer", { n: current.number })
          : t("badge.title", { n: current.number })
      }
      startContent={<Flag aria-hidden className="h-3.5 w-3.5" />}
      onPress={() => go({ at: current.id, compare: null })}
    >
      {t("badge.released", { n: current.number })}
      {newerThanCurrent && (
        <span className="text-foreground/65">
          {" · "}
          {t("badge.newer")}
        </span>
      )}
    </Button>
  );
}
