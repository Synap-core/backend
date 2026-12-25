"use client";

/**
 * A conversation's room, where the person TALKS (decision 75771780 "Chat
 * inside a renderer frame", frame contract 34): the `room` cell of the pod's
 * renderer bundle (the app's own room, `RoomView`) in a frame, reading the
 * channel and its messages through the bridge (`chat.channel`,
 * `chat.messages`) and sending through `chat.send`, which pod admin relays as
 * the person (`use-frame-turn`). No chat is drawn in pod admin's own UI.
 *
 * Where the cell comes from (`roomPlacement`): the local pack of this tab
 * when one is drawing everything and carries the room (the founder's review
 * of a pack before it ships), else the pod's bundle. With no room cell (no
 * bundle, an older bundle), and while it cannot run, the read-only
 * transcript (`RoomMessages`) stands in its place, never a blank. A FAILED
 * read of the pod's renderers is not "no room": it says so, with Retry,
 * above the transcript (rule: an empty result and a failed read are
 * different facts), so the person knows why replying is off.
 *
 * A room cell that declares `presentation: page` (frame contract 37) IS the
 * conversation's page: `ChannelView` places it with `ObjectFrame.page`, and
 * the room fills the region it is given (`page`, told to the cell in its
 * init) instead of the fixed-height box an older bundle's room sits in.
 */

import {
  localPackCellKey,
  type LocalPackUse,
} from "@synap-core/types/renderables";
import { trpc } from "../../../lib/trpc";
import {
  bundleCellPlacement,
  type BundleCellPlacement,
} from "../../_lib/bundle-cell/placement";
import { RendererSkeleton } from "../../_lib/object/content/module-frame";
import {
  CellByKey,
  FailedWithDoor,
} from "../../_lib/object/content/rendered-object";
import { useLocalPack } from "../../_lib/object/content/local-pack/local-pack-provider";
import {
  drawnRead,
  type LocalPackRead,
} from "../../_lib/object/content/local-pack/local-pack-model";
import { RoomMessages } from "../../_lib/object/room-messages";
import { FillRegionContext } from "../../_lib/object/content/fill-height";
import type { PageCellPlace } from "../../_lib/object/views/page-window";

/** The cell's name in Synap's renderer bundle (`synap-renderers.yaml`). */
export const ROOM_CELL = "room";
/** The filter the cell reads its channel from (its reads' `channelId`). */
export const ROOM_CHANNEL_FILTER = "channelId";
/** The room's height: a conversation scrolls inside it, never the page. */
export const ROOM_HEIGHT = "min(72vh, 760px)";
/**
 * Around what stands in for a page room that cannot run (the transcript): the
 * host's window controls lie over the region's top row (`page-window.ts`).
 */
export const ROOM_PAGE_FALLBACK_CLASS = "flex flex-col px-4 pb-4 pt-12";

/**
 * Where the room is drawn from: the local pack's room when the pack draws
 * everything in this tab and carries a room cell, else the pod's (`pod`).
 */
export function roomPlacement(
  pod: BundleCellPlacement,
  local: { read: LocalPackRead | null; use: LocalPackUse | null }
): BundleCellPlacement {
  const status = local.read?.status;
  if (status?.bundle && local.use?.mode === "everything") {
    const packed = bundleCellPlacement(
      { isLoading: false, error: null, data: status },
      ROOM_CELL
    );
    if (packed.state === "cell") {
      return {
        state: "cell",
        cellKey: localPackCellKey(status.bundle.slug, ROOM_CELL),
      };
    }
  }
  return pod;
}

/** The identity the frame starts with: the channel, as its one filter. */
export function roomIdentity(channelId: string) {
  return { filters: { [ROOM_CHANNEL_FILTER]: channelId } };
}

/**
 * Where this tab's room cell comes from (`roomPlacement`), and the Retry of
 * the renderer status read. `ChannelView` reads it to choose its frame's
 * member, and hands it to `ChannelRoom` to draw the room.
 */
export function useRoomPlacement(): {
  placement: BundleCellPlacement;
  retry: () => void;
} {
  const status = trpc.renderers.status.useQuery(undefined, { retry: false });
  const local = useLocalPack();
  return {
    placement: roomPlacement(bundleCellPlacement(status, ROOM_CELL), {
      read: drawnRead(local.connection),
      use: local.settings?.use ?? null,
    }),
    retry: () => void status.refetch(),
  };
}

export function ChannelRoom({
  room,
  channelId,
  workspaceId,
  title,
  page,
}: {
  /**
   * Where the cell comes from, as the page read it. Handed over, never read
   * again here: a second reader mounting on a failed read asks again, and
   * the page goes back to waiting and takes the room away, without end.
   */
  room: ReturnType<typeof useRoomPlacement>;
  channelId: string;
  workspaceId: string | null;
  title: string;
  /**
   * The room is the page (`ObjectFrame.page`): it fills the region and its
   * cell is told where it sits. Absent: the fixed-height box in a page.
   */
  page?: PageCellPlace;
}) {
  const { placement, retry } = room;
  const transcript = <RoomMessages channelId={channelId} />;
  switch (placement.state) {
    case "loading":
      return <RendererSkeleton subject="cell" />;
    // The read failed: say so, with Retry, above the transcript.
    case "failed":
      return (
        <FailedWithDoor
          subject="cell"
          failure={placement.failure}
          retry={retry}
          content={transcript}
        />
      );
    // No room cell here: the transcript, as before.
    case "absent":
      return transcript;
    case "cell":
      if (page) {
        // The region is the page's (`BesidePage`, `PageReader`).
        return (
          <div
            data-testid="channel-room"
            data-room-page={page.placement}
            className="flex min-h-0 flex-1 flex-col"
          >
            <CellByKey
              key={`${placement.cellKey}:${channelId}`}
              cellKey={placement.cellKey}
              identity={roomIdentity(channelId)}
              workspaceId={workspaceId}
              title={title}
              fill
              page={page}
              roomChannelId={channelId}
              fallback={
                <div className={ROOM_PAGE_FALLBACK_CLASS}>{transcript}</div>
              }
              subject="cell"
            />
          </div>
        );
      }
      return (
        <div
          data-testid="channel-room"
          className="flex flex-col"
          style={{ height: ROOM_HEIGHT }}
        >
          <FillRegionContext.Provider value>
            <CellByKey
              // Another channel is another frame: its channel rides its start.
              key={`${placement.cellKey}:${channelId}`}
              cellKey={placement.cellKey}
              identity={roomIdentity(channelId)}
              workspaceId={workspaceId}
              title={title}
              fill
              roomChannelId={channelId}
              fallback={transcript}
              subject="cell"
            />
          </FillRegionContext.Provider>
        </div>
      );
  }
}
