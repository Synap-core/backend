/**
 * The file attached to the pod's ONE input (Home's pill and the ⌘K bar), pure.
 *
 * The file is held in the input (a chip) until a route is taken: nothing is
 * written to the pod before the person chooses what it is for. It rides only
 * on the two routes that can carry it (`routes-model.ts`):
 *   Keep as a note   `capture.execute` with `keepRaw` + `file`: the door
 *                    stores the bytes and links them to the note, and says
 *                    what happened to them (`sourceFile`);
 *   Start work on    the session is created, then the file goes through the
 *                    upload door (`POST /api/files/upload`) into the
 *                    session's own space and its room (`channelId`).
 *
 * The checks here only spare a round trip; each door decides again.
 */

import { isInlineImage } from "../media/stored-media-model";
import type { CommandBarCopyKey } from "./copy";

const MB = 1024 * 1024;

/**
 * The most one attached file may weigh here. `capture.execute` takes the file
 * as base64 text capped at 7,000,000 characters (5 MB of bytes with room to
 * spare); the upload door takes 10 MB. ONE limit for both routes, so a file
 * the input accepted is never refused FOR ITS SIZE by the route chosen
 * afterwards. Its type is the doors' own rule (the upload door's allowlist is
 * not mirrored here): a refused type is said by the route (`uploadRefusal`).
 */
export const ATTACH_MAX_BYTES = 5 * MB;
/** The limit as the person reads it. */
export const ATTACH_MAX_WORDS = "5 MB";

export interface Words {
  key: CommandBarCopyKey;
  vars?: Record<string, string>;
}

/** Why the picked file can't ride, before anything is sent; null = it can. */
export function attachmentProblem(file: {
  name: string;
  size: number;
}): Words | null {
  if (file.size === 0) {
    return { key: "attach.empty", vars: { name: file.name } };
  }
  if (file.size > ATTACH_MAX_BYTES) {
    return {
      key: "attach.tooLarge",
      vars: { name: file.name, limit: ATTACH_MAX_WORDS },
    };
  }
  return null;
}

/**
 * The same, where only a picture makes sense (a comment on a screen): an
 * image the console can draw back (`isInlineImage`).
 */
export function pictureProblem(file: {
  name: string;
  size: number;
  type: string;
}): Words | null {
  return isInlineImage(file.type)
    ? attachmentProblem(file)
    : { key: "attach.notPicture", vars: { name: file.name } };
}

/** The type the doors are told: the browser's, else plain bytes. */
export function attachmentMime(file: { type: string }): string {
  return file.type || "application/octet-stream";
}

/** The base64 text of a `data:` URL (what `FileReader` hands back). */
export function base64OfDataUrl(dataUrl: string): string {
  const comma = dataUrl.indexOf(",");
  return comma === -1 ? "" : dataUrl.slice(comma + 1);
}

/** The upload door's refusal, in words. Never a pointer to another app. */
export function uploadRefusal(status: number): Words {
  switch (status) {
    case 401:
      return { key: "attach.refused.signIn" };
    case 403:
      return { key: "attach.refused.space" };
    case 413:
      return { key: "attach.refused.size", vars: { limit: ATTACH_MAX_WORDS } };
    case 415:
      return { key: "attach.refused.type" };
    default:
      return { key: "attach.refused.other" };
  }
}

/**
 * Where a new session's file goes: the session's own space and its room. A
 * session in no space has nowhere to keep a file (the upload door needs a
 * space the person can write to): said, never guessed.
 */
export function sessionFileLanding(session: {
  workspaceId?: string | null;
  channelId?: string | null;
}):
  { ok: true; workspaceId: string; channelId: string | null } | { ok: false } {
  if (!session.workspaceId) return { ok: false };
  return {
    ok: true,
    workspaceId: session.workspaceId,
    channelId: session.channelId ?? null,
  };
}

export type SentFile =
  { ok: true; fileId: string } | { ok: false; status: number };

/** Sends the file to the upload door. A network failure is a failed upload. */
export async function uploadSessionFile(p: {
  podUrl: string;
  file: Blob;
  fileName: string;
  workspaceId: string;
  channelId: string | null;
  fetchImpl?: typeof fetch;
}): Promise<SentFile> {
  const body = new FormData();
  body.append("file", p.file, p.fileName);
  body.append("workspaceId", p.workspaceId);
  if (p.channelId) body.append("channelId", p.channelId);
  let res: Response;
  try {
    res = await (p.fetchImpl ?? fetch)(
      `${p.podUrl.replace(/\/$/, "")}/api/files/upload`,
      { method: "POST", body, credentials: "include" }
    );
  } catch {
    return { ok: false, status: 0 };
  }
  if (!res.ok) return { ok: false, status: res.status };
  const json: unknown = await res.json().catch(() => null);
  const id =
    json && typeof json === "object"
      ? (json as { entityId?: unknown }).entityId
      : undefined;
  return typeof id === "string" && id.length > 0
    ? { ok: true, fileId: id }
    : { ok: false, status: 0 };
}
