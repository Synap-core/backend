"use client";

/**
 * What a goal PRODUCED (design note 39964291 §5): the goal's sessions'
 * outputs, grouped by what they are, over `projects.outputs({ projectId,
 * trackId })`, the read this section has always made (decision 79eb0b7b, L3).
 * Documents and pages are cards (the newest three, each a door to the object);
 * decisions, findings, lessons and the rest are a count that unfolds into its
 * newest names. The newest still image each session made still sits side by
 * side first, so versions can be compared before "Done when" is judged
 * (`goalGallery`, `MediaView`, one media door).
 *
 * The read stops at its limit, so a count at the limit says "N+". OMITTED
 * when nothing was produced (unless `emptyAnswer`: a closed goal says it made
 * nothing); a failed read says so, with a retry, never "nothing produced".
 */

import Link from "next/link";
import { useT } from "../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../lib/trpc";
import { ResourceRowError } from "../../../(admin)/components/resource-row";
import { MediaView } from "../../media/media-view";
import { objectPage } from "../content/markdown-model";
import { ObjectPageLink } from "../../beside/beside-door";
import {
  goalProduced,
  PRODUCED_CARDS,
  type ProducedGroup,
} from "../goal-sections-model";
import { goalGallery, type GoalOutputItem } from "../output-preview-model";
import { objectViewsT } from "./copy";
import { GOAL_WORK_CATALOGS } from "./goal-work-copy";

/** Outputs read: the newest page of the goal's work. */
const GALLERY_READ_LIMIT = 100;
/** Names listed when a count unfolds. */
const UNFOLDED_NAMES = 8;

const DOOR =
  "break-words rounded-sm text-[12.5px] text-foreground/80 underline decoration-foreground/25 underline-offset-2 hover:text-foreground hover:decoration-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";

function Door({ item }: { item: GoalOutputItem }) {
  const href = objectPage(item.ref.kind, item.ref.id);
  return href ? (
    <ObjectPageLink href={href} className={DOOR}>
      {item.title}
    </ObjectPageLink>
  ) : (
    <span className="break-words text-[12.5px] text-foreground/80">
      {item.title}
    </span>
  );
}

function Group({ group, atLimit }: { group: ProducedGroup; atLimit: boolean }) {
  const t = useT(GOAL_WORK_CATALOGS);
  const n = `${group.items.length}${atLimit ? "+" : ""}`;
  const title = t("goal.produced.group", { label: group.label, n });
  if (group.card) {
    const cards = group.items.slice(0, PRODUCED_CARDS);
    const more = group.items.length - cards.length;
    return (
      <div className="flex flex-col gap-1" data-testid="goal-produced-group">
        <h3 className="text-[12.5px] font-medium text-foreground/80">
          {title}
        </h3>
        <ul className="flex flex-col gap-1">
          {cards.map((item) => (
            <li
              key={item.id}
              className="rounded-lg px-3 py-2 ring-1 ring-inset ring-foreground/10"
            >
              <Door item={item} />
            </li>
          ))}
        </ul>
        {more > 0 && (
          <p className="text-[12px] text-foreground/65">
            {t("goal.produced.more", { n: `${more}${atLimit ? "+" : ""}` })}
          </p>
        )}
      </div>
    );
  }
  return (
    <details data-testid="goal-produced-group">
      <summary className="cursor-pointer rounded-sm text-[12.5px] font-medium text-foreground/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40">
        {title}
      </summary>
      <ul className="mt-1 flex flex-col gap-1 pl-3">
        {group.items.slice(0, UNFOLDED_NAMES).map((item) => (
          <li key={item.id}>
            <Door item={item} />
          </li>
        ))}
      </ul>
    </details>
  );
}

export function GoalGallery({
  projectId,
  goalId,
  emptyAnswer = false,
}: {
  projectId: string;
  goalId: string;
  /** Say "nothing yet" instead of leaving the section out (a closed goal). */
  emptyAnswer?: boolean;
}) {
  const t = objectViewsT();
  const w = useT(GOAL_WORK_CATALOGS);
  const read = trpc.projects.outputs.useQuery(
    { projectId, trackId: goalId, limit: GALLERY_READ_LIMIT },
    { retry: false, staleTime: 30_000 }
  );
  const heading = (
    <h2 className="text-[13px] font-medium text-foreground">
      {w("goal.produced.title")}
    </h2>
  );
  if (read.isLoading) return null;
  if (read.error) {
    return (
      <section className="flex flex-col gap-2" data-testid="goal-produced">
        {heading}
        <ResourceRowError
          message={w("goal.produced.failed")}
          onRetry={() => void read.refetch()}
        />
      </section>
    );
  }
  const items = (read.data?.items ??
    []) as unknown as readonly GoalOutputItem[];
  const tiles = goalGallery(items);
  const produced = goalProduced(items, GALLERY_READ_LIMIT);
  if (items.length === 0) {
    return emptyAnswer ? (
      <section className="flex flex-col gap-2" data-testid="goal-produced">
        {heading}
        <p className="text-[12.5px] text-foreground/65">
          {w("goal.produced.empty")}
        </p>
      </section>
    ) : null;
  }
  return (
    <section className="flex flex-col gap-3" data-testid="goal-produced">
      {heading}
      {tiles.length > 0 && (
        <div className="flex flex-col gap-2" data-goal-gallery="">
          <p className="text-[12px] text-foreground/60">
            {t("goal.gallery.hint")}
          </p>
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
        </div>
      )}
      {produced.groups.map((g) => (
        <Group key={g.key} group={g} atLimit={produced.atLimit} />
      ))}
    </section>
  );
}
