"use client";

/**
 * `/open/channel/:id` — one conversation, where the person talks: its room
 * (`ChannelRoom`, the bundle's `room` cell, which reads the messages and
 * sends as the person through the host), or the read-only transcript
 * (`RoomMessages`) where the pod has no room cell.
 *
 * Read doors: `chat.getChannel` and `chat.getMessages`, both through
 * the canonical channel-visibility gate (`channelVisibilityWhere` /
 * `queryChannelMessages`). A conversation the viewer cannot see is today's
 * named card (`BounceView`), never an admin read.
 *
 * WHERE it draws is its `frame` (`ObjectFrame`): the receiver card on
 * `/open` (`OPEN_FRAME`), or the beside panel (`BESIDE_FRAME`), where a
 * session's room reads next to its session. In the panel, a conversation
 * the viewer cannot see is the frame's own failure (it says so), not the
 * receiver's full-page card.
 *
 * A room cell that IS the conversation's page (frame contract 37, the cell
 * declares `presentation: page`, read through `cellPresentation`) is placed
 * by `frame.page`: no object page around it (no header, "Updated", Advanced,
 * "Belongs to" chip or fixed-height box), the cell draws all of it and the
 * frame keeps only its window controls (the side panel's Full screen and
 * Close; full screen's mark, Side panel and Share). An older bundle's room,
 * a pod with no room cell, and a frame with no `page` member keep today's
 * object page around the room. While the room's place or its declaration is
 * read, the frame's own loading is drawn, never an object page that would
 * then vanish.
 */

import { trpc } from "../../../lib/trpc";
import { formatRelative } from "../../../lib/format";
import { couldNotLoad, loadFailure } from "../../_lib/object/load-failure";
import { useReauthOnUnauthorized } from "../../_lib/object/use-reauth";
import type { ObjectFrame } from "../../_lib/object/views/object-frame";
import { OPEN_FRAME } from "../open-shell";
import { ChannelRoom, useRoomPlacement } from "./channel-room";
import {
  WithCellPresentation,
  isPageCell,
} from "../../_lib/object/content/page-cell-read";
import { BounceView } from "./bounce-view";
import { Pill } from "../../_lib/object/provenance-chips";
import { kindIcon } from "../../_lib/object/kind-icon";
import { openIn } from "../../../lib/open-in";
import { openT } from "../copy";
import { linkedObjectChip } from "./channel-model";
import { useRoomArrivesBeside } from "../../_lib/beside/room-arrival";

export function ChannelView({
  id,
  frame = OPEN_FRAME,
}: {
  id: string;
  frame?: ObjectFrame;
}) {
  const channel = trpc.chat.getChannel.useQuery(
    { channelId: id, includeContext: false },
    { retry: false }
  );
  useReauthOnUnauthorized(channel.error);
  // The room's full page is the side panel's Full screen, or nothing: any
  // other arrival goes back beside the page it came from.
  useRoomArrivesBeside(id, frame === OPEN_FRAME);
  // Where the room cell comes from: read with the channel (one cached read,
  // the room draws from the same), so a page cell is known before drawing.
  const room = useRoomPlacement();
  const loadingLabel = "Loading conversation…";

  if (channel.isLoading) return frame.loading(loadingLabel);
  const code = channel.error?.data?.code;
  // The receiver page names what it cannot show (`BounceView`); any other
  // frame says it in its own failure.
  if ((code === "NOT_FOUND" || code === "FORBIDDEN") && frame === OPEN_FRAME) {
    return <BounceView type="channel" id={id} viewerIsPodAdmin={false} />;
  }
  const row = channel.data?.channel;
  const fail = loadFailure(channel.error, "Channel");
  if (fail || !row) {
    return frame.failure({
      kind: "channel",
      id,
      failure: fail ?? couldNotLoad("Channel"),
    });
  }

  const title = row.title?.trim() || "Untitled conversation";
  const workspaceId = row.workspaceId ?? null;
  // Today's page around the room: an older bundle's room, a pod with no
  // room cell, a failed read, or a frame with no `page` member.
  const objectPage = () =>
    frame.object({
      header: { kind: "channel", title },
      facts: row.updatedAt
        ? [{ label: "Updated", value: formatRelative(row.updatedAt) }]
        : undefined,
      advanced: {
        ids: [
          { label: "Conversation id", value: row.id },
          ...(row.workspaceId
            ? [{ label: "Space id", value: row.workspaceId }]
            : []),
        ],
      },
      children: (
        <>
          <LinkedObject linked={channel.data?.linkedObject} />
          <ChannelRoom
            room={room}
            channelId={id}
            workspaceId={workspaceId}
            title={title}
          />
        </>
      ),
    });

  const page = frame.page;
  // A frame that can place a page cell waits for the room's place.
  if (page && room.placement.state === "loading") {
    return frame.loading(loadingLabel);
  }
  if (page && room.placement.state === "cell") {
    return (
      <WithCellPresentation cellKey={room.placement.cellKey}>
        {(read) =>
          read.state === "loading"
            ? frame.loading(loadingLabel)
            : isPageCell(read)
              ? page({
                  kind: "channel",
                  id,
                  title,
                  cell: (place) => (
                    <ChannelRoom
                      room={room}
                      channelId={id}
                      workspaceId={workspaceId}
                      title={title}
                      page={place}
                    />
                  ),
                })
              : objectPage()
        }
      </WithCellPresentation>
    );
  }
  return objectPage();
}

/** The door to what this conversation belongs to: its session, entity, … */
function LinkedObject({
  linked,
}: {
  linked: Parameters<typeof linkedObjectChip>[0];
}) {
  const chip = linkedObjectChip(linked);
  if (!chip) return null;
  const t = openT();
  const Icon = kindIcon(chip.objectKind);
  return (
    <div
      role="group"
      aria-label={t("channel.belongsToLabel")}
      className="flex flex-wrap items-center gap-1.5"
    >
      <Pill
        exit={openIn({
          kind: "object",
          objectKind: chip.objectKind,
          id: chip.id,
        })}
      >
        <span className="text-foreground/55">{t("channel.belongsTo")}</span>
        <Icon aria-hidden className="h-3.5 w-3.5 text-foreground/55" />
        <span className="truncate font-medium text-foreground">
          {chip.label}
        </span>
      </Pill>
    </div>
  );
}
