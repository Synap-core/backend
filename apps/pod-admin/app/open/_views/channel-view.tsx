"use client";

/**
 * `/open/channel/:id` — one conversation, read-only: its latest messages
 * (`RoomMessages`, the transcript a session's room panel draws too).
 * Replying stays in the app.
 *
 * Read doors: `chat.getChannel` and `chat.getMessages`, both through
 * the canonical channel-visibility gate (`channelVisibilityWhere` /
 * `queryChannelMessages`). A conversation the viewer cannot see is today's
 * named card (`BounceView`), never an admin read.
 *
 * WHERE it draws is its `frame` (`ObjectFrame`): the receiver card on
 * `/open` (`OPEN_FRAME`), or the beside panel (`BESIDE_FRAME`), where a
 * session's room reads next to its session. In the panel, a conversation
 * the viewer cannot see is the frame's own failure (it says so and offers
 * the app), not the receiver's full-page card.
 */

import { trpc } from "../../../lib/trpc";
import { formatRelative } from "../../../lib/format";
import { couldNotLoad, loadFailure } from "../../_lib/object/load-failure";
import { OpenInAppLink } from "../../_lib/object/open-in-app-link";
import { useReauthOnUnauthorized } from "../../_lib/object/use-reauth";
import type { ObjectFrame } from "../../_lib/object/views/object-frame";
import { OPEN_FRAME } from "../open-shell";
import { RoomMessages } from "../../_lib/object/room-messages";
import { BounceView } from "./bounce-view";
import { Pill } from "../../_lib/object/provenance-chips";
import { kindIcon } from "../../_lib/object/kind-icon";
import { openIn } from "../../../lib/open-in";
import { openT } from "../copy";
import { linkedObjectChip } from "./channel-model";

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

  if (channel.isLoading) return frame.loading("Loading conversation…");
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

  const openInApp = <OpenInAppLink type="channel" id={id} />;
  return frame.object({
    header: {
      kind: "channel",
      title: row.title?.trim() || "Untitled conversation",
      primaryAction: openInApp,
    },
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
        <RoomMessages channelId={id} enabled={Boolean(channel.data)} />
      </>
    ),
  });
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
