"use client";

/**
 * Share › Public link, as state: a FROZEN copy anyone with the link can read,
 * taken when the person publishes and refreshed only when they publish again;
 * no expiry. Its page is pod admin's own `/d/<token>` (or the pod's showcase
 * site when one is set). Drawn by `public-step.tsx` and Share's list.
 *
 * Doors, all the share doors' own (never a second rule):
 *   create, update   `shares.publish` (a person's publish is direct)
 *   the link         `shares.publicLink`, or what a publish just handed out
 *   stop             `shares.revokePublication` (the link dies for good;
 *                    publishing again makes a new one)
 *   the space's rule the space owner only: `shares.getPolicy` → the document
 *                    cell changed → `shares.setPolicy` (its lossless round trip)
 *
 * Held ONCE per page outside every popover (`WithShare`), so a link the pod
 * could not keep outlives a popover that closes. Its shaping is
 * `public-section-model.ts`.
 */

import { useRef, useState } from "react";
import { trpc } from "../../../../lib/trpc";
import { exportT, type ExportCopyKey } from "../export/copy";
import {
  allowPublicDocumentCopies,
  asksSignIn,
  denyPublicDocumentCopies,
  offersPublicCopy,
  podRefused,
  publicSectionView,
  textStillMoving,
  type PublicCopyAction,
  type PublicCopyFailure,
  type PublicCopyRefusal,
  type PublicCopyDocumentRead,
  type PublicCopyStatusRead,
  type PublicCopyStatusState,
  type PublicLinkRead,
  type PublicSectionView,
} from "./public-section-model";
import {
  PageChanged,
  PageNotRead,
  PageNotSaved,
  type PageSending,
} from "./page-sending";
import { isShownChanged, isUnknownDoor } from "./page-sending-model";

/** What the section needs from its page: its state and its acts. */
export interface PublicCopy {
  view: PublicSectionView;
  pending: PublicCopyAction | null;
  failure: PublicCopyFailure | null;
  /** The failed act had turned public links on in the space first. */
  turnedOn: boolean;
  /** The popover opened: the pod is asked about the public copy. */
  onOpen: () => void;
  onRetry: () => void;
  /** Whether it was published. */
  onPublish: () => Promise<boolean>;
  /** Turn public links on in the space, then publish: one press. */
  onAllowAndPublish: () => Promise<boolean>;
  /** Another step is on screen: what failed on this one is not said there. */
  onLeave: () => void;
  /** Whether it was stopped. */
  onStop: () => Promise<boolean>;
  onAllow: () => void;
  onTurnOff: () => void;
  onCopyResult: (ok: boolean) => void;
}

/** Links were not turned on, or that is not known: nothing was published. */
class NotTurnedOn extends Error {
  constructor(readonly why: unknown) {
    super("not turned on");
  }
}

/** The pod was asked to change nothing: what comes first could not be read. */
class NothingAsked extends Error {}

/** What an act that failed is known to have done. */
function failureOf(
  error: unknown,
  action: PublicCopyAction
): PublicCopyFailure {
  if (error instanceof PageChanged || isShownChanged(error)) return "changed";
  if (error instanceof PageNotSaved) return "save";
  if (textStillMoving(error)) return "moving";
  const nothing = (e: unknown) =>
    e instanceof NothingAsked || e instanceof PageNotRead || podRefused(e);
  if (error instanceof NotTurnedOn)
    return nothing(error.why) ? "allow" : "unsureOn";
  return nothing(error) ? action : "unsure";
}

/** What a failed act says, as a line and in the live region. */
export function publicFailedWords(
  failure: PublicCopyFailure,
  turnedOn: boolean
): string {
  const t = exportT();
  if (!turnedOn) return t(FAILED_WORDS[failure]);
  return failure === "publish"
    ? t("share.public.failed.afterOn")
    : `${t("share.public.failed.on")} ${t(FAILED_WORDS[failure])}`;
}

const FAILED_WORDS = {
  publish: "share.public.failed.publish",
  stop: "share.public.failed.stop",
  allow: "share.public.failed.allow",
  refresh: "share.public.failed.refresh",
  save: "share.public.failed.save",
  moving: "share.public.failed.moving",
  changed: "share.public.failed.changed",
  disallow: "share.public.failed.disallow",
  unsure: "share.public.failed.unsure",
  unsureOn: "share.public.failed.unsureOn",
} as const satisfies Record<PublicCopyFailure, ExportCopyKey>;

/** Why a copy is refused, and its one next step. */
export const REFUSED_WORDS = {
  not_found: "share.public.refused.not_found",
  no_owner: "share.public.refused.no_owner",
  pod_wide: "share.public.refused.pod_wide",
  session_report: "share.public.refused.session_report",
  capture: "share.public.refused.capture",
  library_item: "share.public.refused.library_item",
  item_in_trash: "share.public.refused.item_in_trash",
  part_of_another: "share.public.refused.part_of_another",
  not_allowed: "share.public.refused.not_allowed",
} as const satisfies Record<PublicCopyRefusal, ExportCopyKey>;

/** The document's share facts, from the page's own read (cached). */
function usePublicCopyDocument(documentId: string): {
  read: PublicCopyDocumentRead;
  refetch: () => Promise<unknown>;
} {
  const query = trpc.documents.get.useQuery(
    { documentId, format: "raw" },
    { retry: false }
  );
  const refetch = () => query.refetch();
  if (query.isLoading) return { read: { state: "loading" }, refetch };
  if (query.error || !query.data) return { read: { state: "failed" }, refetch };
  const data = query.data as {
    document: { type: string };
    canShare?: boolean;
    canEdit?: boolean;
  };
  return {
    read: {
      state: "read",
      canShare: data.canShare === true,
      canEdit: data.canEdit === true,
      type: data.document.type,
    },
    refetch,
  };
}

/**
 * The public copy's reads, its acts and what they came to, for
 * `documentId`. Hold it ONCE per page, outside every popover (`WithShare`).
 * `say` speaks in Share's one live region.
 */
export function usePublicCopy(
  documentId: string,
  say: (words: string) => void,
  {
    webPage = false,
    sending = null,
  }: {
    webPage?: boolean;
    /** Holds what is published to what was shown. */
    sending?: PageSending | null;
  } = {}
): PublicCopy {
  const t = exportT();
  const utils = trpc.useUtils();
  const { read: document, refetch: refetchDocument } =
    usePublicCopyDocument(documentId);
  const [opened, setOpened] = useState(false);
  // Asked only for a document the section can speak of: one this person may
  // share or change, of a type the public page draws.
  const askable =
    webPage || (document.state === "read" && offersPublicCopy(document));
  const input = { resourceType: "document" as const, resourceId: documentId };
  const statusQuery = trpc.shares.publicCopy.useQuery(input, {
    enabled: opened && askable,
    retry: false,
  });
  // The link itself, read only once Share is open on a live one.
  const linkQuery = trpc.shares.publicLink.useQuery(input, {
    enabled: opened && askable && statusQuery.data?.publication?.live === true,
    retry: false,
  });
  const publish = trpc.shares.publish.useMutation();
  const revoke = trpc.shares.revokePublication.useMutation();
  const setPolicy = trpc.shares.setPolicy.useMutation();
  // What a publish handed out, for the document it published: the Page
  // panel's second state moves from one made page to another.
  const [handed, setHanded] = useState<{
    documentId: string;
    link: string | null;
  } | null>(null);
  const mine = handed?.documentId === documentId ? handed : null;
  const heldLink = mine?.link ?? null;
  const noAddress = mine !== null && mine.link === null;
  const [pending, setPending] = useState<PublicCopyAction | null>(null);
  const [failure, setFailure] = useState<PublicCopyFailure | null>(null);
  const [turnedOn, setTurnedOn] = useState(false);

  const status: PublicCopyStatusState = !opened
    ? { state: "idle" }
    : statusQuery.error
      ? { state: "failed" }
      : statusQuery.data
        ? {
            state: "read",
            data: statusQuery.data as unknown as PublicCopyStatusRead,
          }
        : { state: "loading" };

  const linkRead: PublicLinkRead = linkQuery.data
    ? {
        state: "read",
        link: linkQuery.data.link,
        noAddress: linkQuery.data.missing === "no_address",
      }
    : isUnknownDoor(linkQuery.error)
      ? // An older pod, which keeps none.
        { state: "read", link: null, noAddress: false }
      : asksSignIn(linkQuery.error)
        ? { state: "elsewhere" }
        : { state: linkQuery.error ? "failed" : "loading" };

  const view = publicSectionView({
    document,
    webPage,
    status,
    linkRead,
    heldLink,
    noAddress,
  });

  /** This press turned public links on, whatever came after. */
  const ruleChanged = useRef(false);
  /**
   * Run one act: one at a time, its failure kept as a line, the read redone.
   * Never rejects: a failed act and a failed re-read each leave their line.
   */
  const run = async (
    action: PublicCopyAction,
    act: () => Promise<void>
  ): Promise<boolean> => {
    if (pending) return false;
    setPending(action);
    setFailure(null);
    setTurnedOn(false);
    ruleChanged.current = false;
    let failed: PublicCopyFailure | null = null;
    try {
      await act();
    } catch (error) {
      failed = failureOf(error, action);
      if (failed === "changed") await sending?.readAgain();
    }
    try {
      await Promise.all([
        utils.shares.publicCopy.invalidate(input),
        utils.shares.publicLink.invalidate(input),
        utils.shares.sharedNow.invalidate({ documentId }),
      ]);
    } catch {
      failed ??= "refresh";
    }
    setPending(null);
    if (failed) {
      setFailure(failed);
      setTurnedOn(ruleChanged.current);
      say(publicFailedWords(failed, ruleChanged.current));
    }
    return failed === null || failed === "refresh";
  };

  type Policy = Awaited<ReturnType<typeof utils.shares.getPolicy.fetch>>;
  /** The space's rule, one cell changed. */
  const writeRule = async (
    change: (policy: Policy) => { version: 1; kinds: Policy }
  ) => {
    const workspaceId =
      status.state === "read" ? status.data.workspaceId : null;
    if (!workspaceId) throw new NothingAsked();
    // Read fresh: the round trip sends back every other cell as it is now.
    const policy = await utils.shares.getPolicy
      .fetch({ workspaceId }, { staleTime: 0 })
      .catch(() => {
        throw new NothingAsked();
      });
    await setPolicy.mutateAsync({ workspaceId, policy: change(policy) });
  };

  // The popover opened: the pod is asked, and a failure left from an earlier
  // opening is not shown again.
  const onOpen = () => {
    // Asked once already: read again, since others share it too.
    if (opened && askable) void statusQuery.refetch();
    setOpened(true);
    setFailure(null);
  };

  /** `first`: what must hold before anything is published. */
  const publishNow = async (first?: () => Promise<void>) => {
    const wasLive = view.kind === "live";
    const shown = await sending?.hold("public");
    await first?.();
    const out = await publish.mutateAsync({
      ...input,
      ...(shown ? { shown } : {}),
    });
    if (out.status === "proposed") {
      say(t("share.public.done.proposed"));
      return;
    }
    // The link comes back only when this publish made it (the first
    // publish, or one after an agent's approved publish).
    if (out.token) {
      setHanded({ documentId, link: out.pageUrl ?? null });
    }
    say(
      t(
        wasLive && out.status === "republished"
          ? "share.public.done.updated"
          : "share.public.done.published"
      )
    );
  };

  return {
    view,
    pending,
    failure,
    turnedOn,
    onOpen,
    // Try again re-reads whatever failed: the document's read, the copy's
    // status, or both.
    onRetry: () => {
      if (document.state === "failed") void refetchDocument();
      if (statusQuery.error || (view.kind === "live" && view.text === "unread"))
        void statusQuery.refetch();
      if (linkQuery.error) void linkQuery.refetch();
    },
    onPublish: () => run("publish", () => publishNow()),
    onAllowAndPublish: () =>
      run("publish", () =>
        publishNow(async () => {
          try {
            await writeRule(allowPublicDocumentCopies);
          } catch (error) {
            throw new NotTurnedOn(error);
          }
          ruleChanged.current = true;
        })
      ),
    onLeave: () => setFailure(null),
    onStop: () =>
      run("stop", async () => {
        await revoke.mutateAsync(input);
        setHanded(null);
        // Dead now, and never drawn again.
        await utils.shares.publicLink.reset(input);
        say(t("share.public.done.stopped"));
      }),
    onAllow: () =>
      void run("allow", async () => {
        await writeRule(allowPublicDocumentCopies);
        say(t("share.public.done.allowed"));
      }),
    onTurnOff: () =>
      void run("disallow", async () => {
        await writeRule(denyPublicDocumentCopies);
        say(t("share.public.done.turnedOff"));
      }),
    onCopyResult: (ok) =>
      say(t(ok ? "share.public.link.copied" : "share.link.copyFailed")),
  };
}
