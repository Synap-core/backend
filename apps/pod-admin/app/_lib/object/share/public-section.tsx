"use client";

/**
 * "Public link": a section of a document's Share popover (`share-menu.tsx`).
 * A FROZEN copy anyone with the link can read, taken when the person
 * publishes and refreshed only when they publish again; no expiry. Its page is
 * pod admin's own `/d/<token>` (or the pod's showcase site when one is set).
 *
 * Doors, all the share doors' own (never a second rule):
 *   Create a public link / Update the copy   `shares.publish` (a person's publish
 *                                      is direct; the link comes back ONCE)
 *   Copy public link                   `shares.publicLink`, then `CopyButton`,
 *                                      said in Share's live region
 *   Stop sharing                       `shares.revokePublication`, after a
 *                                      named confirm (the link dies for good;
 *                                      publishing again makes a new one)
 *   Allow public links in this space   the space owner only: `shares.getPolicy`
 *                                      → the document cell opened →
 *                                      `shares.setPolicy` (its lossless round
 *                                      trip)
 *
 * The section's state lives in `usePublicCopy`, held ONCE per page outside
 * every popover (`WithShare`), so a link the pod could not keep outlives a
 * popover that closes. A web page draws the same state in steps
 * (`public-step.tsx`). Its shaping is `public-section-model.ts`. No filled
 * button at rest: Copy link or Invite is the popover's one filled act
 * (the default-state budget); only the named confirm of Stop sharing fills
 * its destructive verb.
 */

import { useId, useRef, useState } from "react";
import { Button } from "@heroui/react";
import { ambientCatalogLocale } from "@synap-core/types/i18n";
import { formatAbsoluteDate } from "@synap-core/types/value-format";
import { trpc } from "../../../../lib/trpc";
import { StatusPill } from "../../../(admin)/components/status-pill";
import { CopyButton } from "../../copy-button";
import { exportT, type ExportCopyKey } from "../export/copy";
import {
  allowPublicDocumentCopies,
  asksSignIn,
  denyPublicDocumentCopies,
  offersPublicCopy,
  podRefused,
  publicSectionView,
  type PublicCopyAction,
  type PublicCopyFailure,
  type PublicCopyRefusal,
  type PublicCopyDocumentRead,
  type PublicCopyStatusRead,
  type PublicCopyStatusState,
  type PublicLinkRead,
  type PublicSectionView,
} from "./public-section-model";
import { ResourceRowError } from "../../../(admin)/components/resource-row";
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
  onAskStop: () => void;
  onCancelStop: () => void;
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
  not_allowed: "share.public.refused.not_allowed",
} as const satisfies Record<PublicCopyRefusal, ExportCopyKey>;

/** The section as drawn, from its state: no reads. */
export function PublicSection({
  copy,
  spaceName = null,
}: {
  copy: PublicCopy;
  spaceName?: string | null;
}) {
  const t = exportT();
  const headingId = useId();
  const { view, failure } = copy;
  const failed = failure ? publicFailedWords(failure, copy.turnedOn) : null;
  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col items-start gap-2"
      data-public-section={view.kind}
    >
      <h2 id={headingId} className="type-caption font-medium text-foreground">
        {t("share.public.title")}
      </h2>
      <PublicBody copy={copy} t={t} spaceName={spaceName} />
      {failed && (
        <p
          className="type-meta leading-relaxed text-danger"
          role="alert"
          data-public-failed={failure ?? ""}
        >
          {failed}
        </p>
      )}
    </section>
  );
}

const LINE = "type-meta leading-relaxed text-foreground/65";

function PublicBody({
  copy,
  t,
  spaceName,
}: {
  copy: PublicCopy;
  t: ReturnType<typeof exportT>;
  spaceName: string | null;
}) {
  const { view, pending } = copy;
  // What was allowed stays so: said, and undone, where it is done. Links that
  // are out keep working: only Stop ends one.
  const turnOff = (
    <>
      <p className={LINE} data-public-on="">
        {spaceName
          ? t("share.public.on", { space: spaceName })
          : t("share.public.on.unnamed")}
      </p>
      <Button
        size="sm"
        variant="light"
        radius="md"
        isLoading={pending === "disallow"}
        onPress={copy.onTurnOff}
      >
        {t("share.public.turnOff")}
      </Button>
    </>
  );
  switch (view.kind) {
    case "checking":
      return (
        <p className={LINE} role="status">
          {t("share.public.checking")}
        </p>
      );
    case "unread":
      return (
        <ResourceRowError
          compact
          message={t("share.public.unread")}
          onRetry={copy.onRetry}
        />
      );
    case "notAllowed":
      return <p className={LINE}>{t("share.public.notAllowed")}</p>;
    case "notText":
      return <p className={LINE}>{t("share.public.notText")}</p>;
    case "refused":
      return (
        <p className={LINE} data-public-refused={view.reason}>
          {t(REFUSED_WORDS[view.reason])}
        </p>
      );
    case "policyOff": {
      const off = spaceName
        ? t("share.public.policyOff.named", { space: spaceName })
        : t("share.public.policyOff");
      return view.canAllow ? (
        <>
          <p className={LINE}>{off}</p>
          <p className={LINE}>{t("share.public.allow.desc")}</p>
          <Button
            size="sm"
            variant="bordered"
            radius="md"
            isLoading={pending === "allow"}
            onPress={copy.onAllow}
          >
            {t("share.public.allow")}
          </Button>
        </>
      ) : (
        <p className={LINE}>
          {spaceName || view.askWho
            ? `${off} ${
                view.askWho
                  ? t("share.public.policyOff.ask", { who: view.askWho })
                  : t("share.public.policyOff.askOwner")
              }`
            : t("share.public.policyOff.member")}
        </p>
      );
    }
    case "off":
      return (
        <>
          <p className={LINE}>{t("share.public.explain")}</p>
          <Button
            size="sm"
            variant="bordered"
            radius="md"
            isLoading={pending === "publish"}
            onPress={() => void copy.onPublish()}
          >
            {t("share.public.publish")}
          </Button>
          {view.canTurnOff && turnOff}
        </>
      );
    case "confirmStop":
      return (
        <div role="group" className="flex flex-col items-start gap-2">
          <p className="type-meta font-medium text-foreground">
            {t("share.public.stop.question")}
          </p>
          <p className={LINE}>
            {t(
              view.mayPublishAgain
                ? "share.public.stop.consequence"
                : "share.public.stop.consequence.closed"
            )}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="bordered"
              radius="md"
              autoFocus
              onPress={copy.onCancelStop}
            >
              {t("share.public.stop.cancel")}
            </Button>
            <Button
              size="sm"
              color="danger"
              variant="solid"
              radius="md"
              isLoading={pending === "stop"}
              onPress={() => void copy.onStop()}
            >
              {t("share.public.stop.confirm")}
            </Button>
          </div>
        </div>
      );
    case "live": {
      const locale = ambientCatalogLocale();
      const day = view.publishedAt
        ? formatAbsoluteDate(view.publishedAt, Date.now(), { locale })
        : null;
      return (
        <>
          {day && (
            <StatusPill
              // Published, but the link shows nothing while the space's
              // public pages are off: the mark says so too.
              kind={view.pagesOff ? "stale" : "healthy"}
              label={t("share.public.published", { date: day })}
            />
          )}
          {/* Publishing again is refused while the rule is closed: no line
              sends anybody to it. */}
          <p className={LINE}>
            {t(
              view.canUpdate
                ? "share.public.explain"
                : "share.public.explain.closed"
            )}
          </p>
          {view.pagesOff && (
            <p className={LINE} data-public-pages-off="">
              {t("share.public.pagesOff")}
            </p>
          )}
          {view.link ? (
            <>
              <CopyButton
                text={view.link}
                label={t("share.public.link.copy")}
                copiedLabel={t("share.public.link.copied")}
                variant="flat"
                onResult={copy.onCopyResult}
              />
              {view.once && (
                <p className={LINE} data-public-link-once="">
                  {t("share.public.link.once")}
                </p>
              )}
            </>
          ) : view.linkState === "loading" ? (
            <p className={LINE} role="status">
              {t("share.public.link.checking")}
            </p>
          ) : view.linkState === "elsewhere" ? (
            <p className={LINE} data-public-link-elsewhere="">
              {t("share.public.link.elsewhere")}
            </p>
          ) : view.linkState === "failed" ? (
            <ResourceRowError
              compact
              message={t("share.public.link.unread")}
              onRetry={copy.onRetry}
            />
          ) : (
            <p className={LINE} data-public-link-not-held="">
              {t(
                view.noAddress
                  ? "share.public.link.noAddress"
                  : view.canUpdate
                    ? "share.public.link.notHeld"
                    : "share.public.link.notHeld.closed"
              )}
            </p>
          )}
          {!view.canUpdate && (
            <p className={LINE}>{t("share.public.update.off")}</p>
          )}
          <div className="flex flex-wrap gap-2">
            {view.canUpdate && (
              <Button
                size="sm"
                variant="bordered"
                radius="md"
                isLoading={pending === "publish"}
                onPress={() => void copy.onPublish()}
              >
                {t("share.public.update")}
              </Button>
            )}
            <Button
              size="sm"
              color="danger"
              variant="light"
              radius="md"
              onPress={copy.onAskStop}
            >
              {t("share.public.stop")}
            </Button>
          </div>
          {view.canTurnOff && turnOff}
        </>
      );
    }
  }
}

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
  };
  return {
    read: {
      state: "read",
      canShare: data.canShare === true,
      type: data.document.type,
    },
    refetch,
  };
}

/**
 * The Public copy section's reads, its acts and what they came to, for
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
  // Asked only for a document the section can offer: one it may share, of
  // a type the public page draws.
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
  const [confirmingStop, setConfirmingStop] = useState(false);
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
    confirmingStop,
    pending,
    failure,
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

  // The popover opened: the pod is asked, and a confirm or a failure left
  // from an earlier opening is not shown again.
  const onOpen = () => {
    // Asked once already: read again, since others share it too.
    if (opened && askable) void statusQuery.refetch();
    setOpened(true);
    setConfirmingStop(false);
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
      if (statusQuery.error) void statusQuery.refetch();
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
    onAskStop: () => {
      setFailure(null);
      setConfirmingStop(true);
    },
    onCancelStop: () => setConfirmingStop(false),
    onStop: () =>
      run("stop", async () => {
        await revoke.mutateAsync(input);
        setHanded(null);
        // Dead now, and never drawn again.
        await utils.shares.publicLink.reset(input);
        setConfirmingStop(false);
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
