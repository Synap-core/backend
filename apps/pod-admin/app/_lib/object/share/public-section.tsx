"use client";

/**
 * "Public copy": a section of a document's Share popover (`share-menu.tsx`).
 * A FROZEN copy anyone with the link can read, taken when the person
 * publishes and refreshed only when they publish again; no expiry. Its page is
 * pod admin's own `/d/<token>` (or the pod's showcase site when one is set).
 *
 * Doors, all the share doors' own (never a second rule):
 *   Publish a copy / Update the copy   `shares.publish` (a person's publish
 *                                      is direct; the link comes back ONCE)
 *   Copy public link                   `CopyButton`, said in Share's live
 *                                      region
 *   Stop sharing                       `shares.revokePublication`, after a
 *                                      named confirm (the link dies for good;
 *                                      publishing again makes a new one)
 *   Allow public copies in this space  the space owner only: `shares.getPolicy`
 *                                      → the document cell opened →
 *                                      `shares.setPolicy` (its lossless round
 *                                      trip)
 *
 * The section's state lives in `usePublicCopy`, held ONCE per page outside
 * every popover (`WithShare`), so the link a publish handed out outlives a
 * popover that closes. Its shaping is `public-section-model.ts`. No filled
 * button at rest: the popover's one filled act stays Send a link's Copy link
 * (the default-state budget); only the named confirm of Stop sharing fills
 * its destructive verb.
 */

import { useId, useState } from "react";
import { Button } from "@heroui/react";
import { ambientCatalogLocale } from "@synap-core/types/i18n";
import { formatAbsoluteDate } from "@synap-core/types/value-format";
import { trpc } from "../../../../lib/trpc";
import { StatusPill } from "../../../(admin)/components/status-pill";
import { CopyButton } from "../../copy-button";
import { exportT, type ExportCopyKey } from "../export/copy";
import {
  allowPublicDocumentCopies,
  publicSectionView,
  type PublicCopyAction,
  type PublicCopyDocumentRead,
  type PublicCopyStatusRead,
  type PublicCopyStatusState,
  type PublicSectionView,
} from "./public-section-model";

/** What the section needs from its page: its state and its acts. */
export interface PublicCopy {
  view: PublicSectionView;
  pending: PublicCopyAction | null;
  failure: PublicCopyAction | null;
  /** The popover opened: the pod is asked about the public copy. */
  onOpen: () => void;
  onRetry: () => void;
  onPublish: () => void;
  onAskStop: () => void;
  onCancelStop: () => void;
  onStop: () => void;
  onAllow: () => void;
  onCopyResult: (ok: boolean) => void;
}

/** What a failed act says, as a line and in the live region. */
const FAILED_WORDS = {
  publish: "share.public.failed.publish",
  stop: "share.public.failed.stop",
  allow: "share.public.failed.allow",
} as const satisfies Record<PublicCopyAction, ExportCopyKey>;

/** The section as drawn, from its state: no reads. */
export function PublicSection({ copy }: { copy: PublicCopy }) {
  const t = exportT();
  const headingId = useId();
  const { view, pending, failure } = copy;
  const failed = failure ? t(FAILED_WORDS[failure]) : null;
  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col items-start gap-2"
      data-public-section={view.kind}
    >
      <h2 id={headingId} className="text-[13px] font-medium text-foreground">
        {t("share.public.title")}
      </h2>
      <PublicBody copy={copy} t={t} />
      {failed && (
        <p
          className="text-[12.5px] leading-relaxed text-danger"
          role="alert"
          data-public-failed={failure ?? ""}
        >
          {failed}
        </p>
      )}
    </section>
  );
}

const LINE = "text-[12.5px] leading-relaxed text-foreground/65";

function PublicBody({
  copy,
  t,
}: {
  copy: PublicCopy;
  t: ReturnType<typeof exportT>;
}) {
  const { view, pending } = copy;
  switch (view.kind) {
    case "checking":
      return (
        <p className={LINE} role="status">
          {t("share.public.checking")}
        </p>
      );
    case "unread":
      return (
        <>
          <p className={LINE}>{t("share.public.unread")}</p>
          <Button
            size="sm"
            variant="bordered"
            radius="md"
            onPress={copy.onRetry}
          >
            {t("share.public.retry")}
          </Button>
        </>
      );
    case "notAllowed":
      return <p className={LINE}>{t("share.public.notAllowed")}</p>;
    case "notText":
      return <p className={LINE}>{t("share.public.notText")}</p>;
    case "refused":
      return <p className={LINE}>{t("share.public.refused")}</p>;
    case "policyOff":
      return view.canAllow ? (
        <>
          <p className={LINE}>{t("share.public.policyOff")}</p>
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
        <p className={LINE}>{t("share.public.policyOff.member")}</p>
      );
    case "off":
      return (
        <>
          <p className={LINE}>{t("share.public.explain")}</p>
          <Button
            size="sm"
            variant="bordered"
            radius="md"
            isLoading={pending === "publish"}
            onPress={copy.onPublish}
          >
            {t("share.public.publish")}
          </Button>
        </>
      );
    case "confirmStop":
      return (
        <div role="group" className="flex flex-col items-start gap-2">
          <p className="text-[12.5px] font-medium text-foreground">
            {t("share.public.stop.question")}
          </p>
          <p className={LINE}>{t("share.public.stop.consequence")}</p>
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
              onPress={copy.onStop}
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
              kind="healthy"
              label={t("share.public.published", { date: day })}
            />
          )}
          <p className={LINE}>{t("share.public.explain")}</p>
          {view.pagesOff && (
            <p className={LINE} data-public-pages-off="">
              {t("share.public.pagesOff")}
            </p>
          )}
          {view.link ? (
            <CopyButton
              text={view.link}
              label={t("share.public.link.copy")}
              copiedLabel={t("share.public.link.copied")}
              variant="flat"
              onResult={copy.onCopyResult}
            />
          ) : (
            <p className={LINE} data-public-link-not-held="">
              {t(
                view.noAddress
                  ? "share.public.link.noAddress"
                  : "share.public.link.notHeld"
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
                onPress={copy.onPublish}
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
        </>
      );
    }
  }
}

/** The document's share facts, from the page's own read (cached). */
function usePublicCopyDocument(documentId: string): PublicCopyDocumentRead {
  const query = trpc.documents.get.useQuery(
    { documentId, format: "raw" },
    { retry: false }
  );
  if (query.isLoading) return { state: "loading" };
  if (query.error || !query.data) return { state: "failed" };
  const data = query.data as {
    document: { type: string };
    canShare?: boolean;
  };
  return {
    state: "read",
    canShare: data.canShare === true,
    type: data.document.type,
  };
}

/**
 * The Public copy section's reads, its acts and what they came to, for
 * `documentId`. Hold it ONCE per page, outside every popover (`WithShare`).
 * `say` speaks in Share's one live region.
 */
export function usePublicCopy(
  documentId: string,
  say: (words: string) => void
): PublicCopy {
  const t = exportT();
  const utils = trpc.useUtils();
  const document = usePublicCopyDocument(documentId);
  const [opened, setOpened] = useState(false);
  const canShare = document.state === "read" && document.canShare;
  const input = { resourceType: "document" as const, resourceId: documentId };
  const statusQuery = trpc.shares.publicCopy.useQuery(input, {
    enabled: opened && canShare,
    retry: false,
  });
  const publish = trpc.shares.publish.useMutation();
  const revoke = trpc.shares.revokePublication.useMutation();
  const setPolicy = trpc.shares.setPolicy.useMutation();
  const [heldLink, setHeldLink] = useState<string | null>(null);
  const [noAddress, setNoAddress] = useState(false);
  const [confirmingStop, setConfirmingStop] = useState(false);
  const [pending, setPending] = useState<PublicCopyAction | null>(null);
  const [failure, setFailure] = useState<PublicCopyAction | null>(null);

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

  const view = publicSectionView({
    document,
    status,
    heldLink,
    noAddress,
    confirmingStop,
    pending,
    failure,
  });

  /** Run one act: one at a time, its failure kept as a line, the read redone. */
  const run = async (action: PublicCopyAction, act: () => Promise<void>) => {
    if (pending) return;
    setPending(action);
    setFailure(null);
    try {
      await act();
    } catch {
      setFailure(action);
      say(t(FAILED_WORDS[action]));
    } finally {
      setPending(null);
      await utils.shares.publicCopy.invalidate(input);
    }
  };

  return {
    view,
    pending,
    failure,
    onOpen: () => setOpened(true),
    onRetry: () => void statusQuery.refetch(),
    onPublish: () =>
      void run("publish", async () => {
        const wasLive = view.kind === "live";
        const out = await publish.mutateAsync(input);
        if (out.status === "proposed") {
          say(t("share.public.done.proposed"));
          return;
        }
        // The link comes back only when this publish made it (the first
        // publish, or one after an agent's approved publish).
        if (out.token) {
          setHeldLink(out.pageUrl ?? null);
          setNoAddress(!out.pageUrl);
        }
        say(
          t(
            wasLive && out.status === "republished"
              ? "share.public.done.updated"
              : "share.public.done.published"
          )
        );
      }),
    onAskStop: () => {
      setFailure(null);
      setConfirmingStop(true);
    },
    onCancelStop: () => setConfirmingStop(false),
    onStop: () =>
      void run("stop", async () => {
        await revoke.mutateAsync(input);
        setHeldLink(null);
        setNoAddress(false);
        setConfirmingStop(false);
        say(t("share.public.done.stopped"));
      }),
    onAllow: () =>
      void run("allow", async () => {
        const workspaceId =
          status.state === "read" ? status.data.workspaceId : null;
        if (!workspaceId) throw new Error("no space");
        // Read fresh: the round trip sends back every other cell as it is now.
        const policy = await utils.shares.getPolicy.fetch(
          { workspaceId },
          { staleTime: 0 }
        );
        await setPolicy.mutateAsync({
          workspaceId,
          policy: allowPublicDocumentCopies(policy),
        });
        say(t("share.public.done.allowed"));
      }),
    onCopyResult: (ok) =>
      say(t(ok ? "share.public.link.copied" : "share.link.copyFailed")),
  };
}
