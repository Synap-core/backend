"use client";

/**
 * A goal's versions, SIDE BY SIDE (decision 79eb0b7b, L3): the newest still
 * image each of its sessions made (`goalGallery`), so the person compares v3,
 * v4 and the 2D take on the goal's own page before judging "Done when".
 *
 * Read: `projects.outputs({ projectId, trackId })`, the goal's sessions'
 * outputs with their preview facts; drawn through the ONE media door
 * (`MediaView`: a click opens it full size), each caption a door to the
 * session that made it. OMITTED when no session made an image; a failed
 * read says so, with a retry.
 */

import Link from "next/link";
import { trpc } from "../../../../lib/trpc";
import { ResourceRowError } from "../../../(admin)/components/resource-row";
import { MediaView } from "../../media/media-view";
import { objectPage } from "../content/markdown-model";
import { goalGallery, type GoalOutputItem } from "../output-preview-model";
import { objectViewsT } from "./copy";

/** Outputs read for the gallery: the newest page of the goal's work. */
const GALLERY_READ_LIMIT = 100;

const DOOR =
  "break-words rounded-sm text-[12.5px] text-foreground/80 underline decoration-foreground/25 underline-offset-2 hover:text-foreground hover:decoration-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";

export function GoalGallery({
  projectId,
  goalId,
}: {
  projectId: string;
  goalId: string;
}) {
  const t = objectViewsT();
  const read = trpc.projects.outputs.useQuery(
    { projectId, trackId: goalId, limit: GALLERY_READ_LIMIT },
    { retry: false, staleTime: 30_000 }
  );
  if (read.isLoading) return null;
  if (read.error) {
    return (
      <section className="flex flex-col gap-2">
        <h2 className="text-[13px] font-medium text-foreground">
          {t("goal.gallery.title")}
        </h2>
        <ResourceRowError
          message={t("goal.gallery.failed")}
          onRetry={() => void read.refetch()}
        />
      </section>
    );
  }
  const tiles = goalGallery(
    (read.data?.items ?? []) as unknown as readonly GoalOutputItem[]
  );
  if (tiles.length === 0) return null;
  return (
    <section className="flex flex-col gap-2" data-goal-gallery="">
      <h2 className="text-[13px] font-medium text-foreground">
        {t("goal.gallery.title")}
      </h2>
      <p className="text-[12px] text-foreground/60">{t("goal.gallery.hint")}</p>
      <ul className="flex flex-wrap items-start gap-4">
        {tiles.map((tile) => {
          const sessionHref = objectPage("session", tile.sessionId);
          return (
            <li
              key={tile.sessionId}
              className="flex min-w-0 max-w-[16rem] flex-col gap-1.5"
            >
              <MediaView
                media={tile.preview.media}
                alt={tile.item.title}
                size="thumb"
                viaEntityId={tile.preview.viaEntityId}
              />
              {sessionHref ? (
                <Link href={sessionHref} className={DOOR}>
                  {tile.sessionTitle}
                </Link>
              ) : (
                <span className="text-[12.5px] text-foreground/80">
                  {tile.sessionTitle}
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
