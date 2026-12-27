/**
 * A LIVE source read through a frame (frame contract 62;
 * `@synap-core/types/cell-bridge` `source-reads.ts`): `source.live` and
 * `source.image`. The frame read door has already refused everyone but a
 * signed-in person and every surface that does not declare the read
 * (`frame-read.ts`, 18).
 *
 *   source.live   the person's own connection of that service
 *                 (`liveConnectionFor`), read by the one live door
 *                 (`readConnectionLive`): kept nowhere.
 *   source.image  the picture of an item the pod itself listed for this
 *                 person minutes ago (`listedImageUrl`): the page names the
 *                 item, never an address. The address came from outside, so it
 *                 goes through the guarded media download (every hop https,
 *                 resolved and refused on any non-public address, size and time
 *                 capped); the BYTES must be a raster image. Held in a small
 *                 memory cache, never written.
 */

import {
  SOURCE_IMAGE_MAX_BYTES,
  type SourceImageAnswer,
  type SourceLiveAnswer,
} from "@synap-core/types/cell-bridge";
import { MINUTE_MS } from "@synap-core/types/time";
import { safePublicFetch } from "@synap/shared-utils";
import { TRPCError } from "@trpc/server";
import {
  listedImageUrl,
  liveConnectionFor,
  readConnectionLive,
} from "../capabilities/connection-live.js";
import { exceedsImageBounds } from "../media-copy/fetch-image.js";
import { sniffImageSize, sniffImageType } from "../media-copy/image-sniff.js";
import { fetchGuardedBytes } from "../media-copy/remote-fetch.js";
import { shortMemo } from "./short-memo.js";

const IMAGE_TIMEOUT_MS = 8_000;
const badRequest = (message: string) =>
  new TRPCError({ code: "BAD_REQUEST", message });

export async function readSourceLive(input: {
  userId: string;
  provider: string;
  kind: string;
  parentId?: string;
  cursor?: string;
}): Promise<SourceLiveAnswer> {
  const { userId, provider, kind } = input;
  const connection = await liveConnectionFor(userId, provider, kind);
  if (!connection) return { status: "not_connected" };
  const outcome = await readConnectionLive({
    ...input,
    connectionId: connection.connectionId,
  });
  if (outcome.ok) {
    return {
      status: "ok",
      items: outcome.items,
      nextCursor: outcome.nextCursor,
    };
  }
  switch (outcome.reason) {
    case "failed": {
      // The way out in a word and a time; its links stay with the host.
      const { errorClass, remedy, retryAt } = outcome.failure;
      return {
        status: "failed",
        failure: {
          errorClass,
          ...(remedy ? { remedy } : {}),
          ...(retryAt ? { retryAt } : {}),
        },
      };
    }
    case "paused":
      return { status: "paused" };
    // Disconnected between the two reads.
    case "not_found":
      return { status: "not_connected" };
    default:
      throw badRequest(outcome.error);
  }
}

/** A page of pictures asks for its connection once, not once per picture. */
const connections = shortMemo<Awaited<ReturnType<typeof liveConnectionFor>>>(
  5_000,
  500
);
/** At most 48 pictures of `SOURCE_IMAGE_MAX_BYTES`: under 50 MB. */
const pictures = shortMemo<{ mimeType: string; size: number; base64: string }>(
  10 * MINUTE_MS,
  48
);

/** For tests: forget the kept connections and pictures. */
export function clearSourceImageCache(): void {
  connections.clear();
  pictures.clear();
}

class PictureFailed extends Error {}

/** Fetched as anyone would, with nothing of the person's; throws the reason. */
async function fetchPicture(url: string) {
  const got = await fetchGuardedBytes(url, {
    maxBytes: SOURCE_IMAGE_MAX_BYTES,
    timeoutMs: IMAGE_TIMEOUT_MS,
    accept: "image/*",
    fetch: (u, init, hops) =>
      safePublicFetch(u, init, hops, { httpsOnly: true }),
  });
  if (!got.ok) throw new PictureFailed(got.reason);
  const mimeType = sniffImageType(got.bytes);
  const size = mimeType && sniffImageSize(got.bytes, mimeType);
  if (!mimeType || (size && exceedsImageBounds(size))) {
    throw new PictureFailed("not_image");
  }
  return {
    mimeType,
    size: got.bytes.length,
    base64: got.bytes.toString("base64"),
  };
}

export async function readSourceImage(input: {
  userId: string;
  provider: string;
  kind: string;
  parentId?: string;
  id: string;
}): Promise<SourceImageAnswer> {
  const { userId, provider, kind, parentId, id } = input;
  const connection = await connections.get(
    [userId, provider, kind].join("\u0000"),
    () => liveConnectionFor(userId, provider, kind)
  );
  if (!connection) return { status: "not_connected" };
  if (connection.state === "paused") return { status: "paused" };
  const url = listedImageUrl(
    {
      userId,
      connectionId: connection.connectionId,
      provider,
      kind,
      ...(parentId !== undefined ? { parentId } : {}),
    },
    id
  );
  if (!url) return { status: "not_listed" };
  try {
    return {
      status: "ok",
      id,
      ...(await pictures.get(url, () => fetchPicture(url))),
    };
  } catch (err) {
    if (err instanceof PictureFailed) {
      return { status: "failed", reason: err.message };
    }
    throw err;
  }
}
