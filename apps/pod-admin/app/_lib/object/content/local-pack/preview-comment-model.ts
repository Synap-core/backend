/**
 * A comment made on a lab PREVIEW of pod admin (founder decision 2323ac0b,
 * 26 Dec 2026: it opens the work session on the person's own pod through a
 * link). The preview runs on the lab, the session lives on another pod, and
 * nothing signs in from one to the other: the preview only opens
 * `/open/session/<id>?comment=<what was on screen>` on the person's pod,
 * where the local pack's own comment box writes it, on Send.
 *
 * Pure: `readPreviewBuild` (what the image says it is), `homeOrigin` (the
 * address the person typed), `previewCommentHref` (the link) and
 * `readArrivingComment` (the link read back, untrusted until it passes the
 * comment contract).
 */

import { isUuid } from "@synap-core/types/property-render";
import {
  sessionCommentInput,
  type CommentTarget,
  type ScreenNow,
} from "./local-pack-comment-model";

export const ARRIVING_COMMENT_PARAM = "comment";
/** Where this browser keeps the address of the person's own pod admin. */
export const HOME_POD_KEY = "synap:preview-home-pod";

export type PreviewBuild = CommentTarget & {
  build: { source: "preview"; tag: string; sha: string };
};

/**
 * `<tag> <sha> <session id>`, the image's `POD_ADMIN_PREVIEW` (set by
 * `pod-admin-preview.yml` alone), or null: a release, or a PR whose text
 * names no `Pod session:` (no Comment then).
 */
export function readPreviewBuild(raw: string | undefined): PreviewBuild | null {
  const [tag, sha, sessionId, ...rest] = (raw ?? "").trim().split(/\s+/);
  if (!tag || !sha || !sessionId || rest.length > 0) return null;
  if (!/^pr-\d+-[0-9a-f]{7}$/.test(tag)) return null;
  if (!/^[0-9a-f]{40}$/.test(sha) || !isUuid(sessionId)) return null;
  return { sessionId, build: { source: "preview", tag, sha } };
}

/** The https origin of what was typed (the scheme may be left out), or null. */
export function homeOrigin(typed: string): string | null {
  const text = typed.trim();
  if (!text) return null;
  try {
    const url = new URL(
      /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`
    );
    if (url.protocol !== "https:" || url.username || url.password) return null;
    return url.hostname.includes(".") ? url.origin : null;
  } catch {
    return null;
  }
}

/** The link that opens the comment box on the person's own pod. */
export function previewCommentHref(
  home: string,
  preview: PreviewBuild,
  screen: Omit<ScreenNow, "screenshot">
): string {
  const url = new URL(`/open/session/${preview.sessionId}`, home);
  const { tag, sha } = preview.build;
  url.searchParams.set(
    ARRIVING_COMMENT_PARAM,
    JSON.stringify({ ...screen, tag, sha })
  );
  return url.href;
}

export interface ArrivingCommentLink {
  target: PreviewBuild;
  screen: ScreenNow;
}

/**
 * The comment a link asks for, or null. The link is anyone's to write, so it
 * only fills in WHAT WAS ON SCREEN, checked by the contract Send uses, and
 * only on that session's own page; the person writes the words and sends.
 */
export function readArrivingComment(
  pathname: string,
  search: string
): ArrivingCommentLink | null {
  const sessionId = /^\/open\/session\/([^/]+)\/?$/.exec(pathname)?.[1];
  const raw = new URLSearchParams(search).get(ARRIVING_COMMENT_PARAM);
  if (!sessionId || !raw) return null;
  let v: Record<string, unknown>;
  try {
    v = Object(JSON.parse(raw)) as Record<string, unknown>;
  } catch {
    return null;
  }
  const target = readPreviewBuild(`${v.tag} ${v.sha} ${sessionId}`);
  if (
    !target ||
    typeof v.pathname !== "string" ||
    typeof v.search !== "string" ||
    typeof v.width !== "number" ||
    typeof v.height !== "number"
  ) {
    return null;
  }
  const screen: ScreenNow = {
    pathname: v.pathname,
    search: v.search,
    width: v.width,
    height: v.height,
  };
  // The words are a stand-in: only the screen is checked here.
  return sessionCommentInput(target, screen, "-", sessionId)
    ? { target, screen }
    : null;
}
