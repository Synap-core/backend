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

/** The cell's name in Synap's renderer bundle (`synap-renderers.yaml`). */
export const ROOM_CELL = "room";
/** The filter the cell reads its channel from (its reads' `channelId`). */
export const ROOM_CHANNEL_FILTER = "channelId";
/** The room's height: a conversation scrolls inside it, never the page. */
export const ROOM_HEIGHT = "min(72vh, 760px)";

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

export function ChannelRoom({
  channelId,
  workspaceId,
  title,
}: {
  channelId: string;
  workspaceId: string | null;
  title: string;
}) {
  const status = trpc.renderers.status.useQuery(undefined, { retry: false });
  const local = useLocalPack();
  const placement = roomPlacement(bundleCellPlacement(status, ROOM_CELL), {
    read: drawnRead(local.connection),
    use: local.settings?.use ?? null,
  });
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
          retry={() => void status.refetch()}
          content={transcript}
        />
      );
    // No room cell here: the transcript, as before.
    case "absent":
      return transcript;
    case "cell":
      return (
        <div
          data-testid="channel-room"
          className="flex flex-col"
          style={{ height: ROOM_HEIGHT }}
        >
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
        </div>
      );
  }
}
