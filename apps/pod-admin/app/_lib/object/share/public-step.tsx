"use client";

/**
 * Share › Public link, one step past the list: create it, or copy, update and
 * stop the one that is there. Its state and acts are `usePublicCopy`
 * (`use-public-copy.ts`). `sending`: a web page only, held to what was shown;
 * any other document's link gives its text as it was when it was created or
 * updated, and says of which day.
 *
 * Public links off in the space: who may turn them on does it with the link,
 * in one press, told it is for everyone there; anybody else is told who can.
 */

import { useState, type ReactNode } from "react";
import { Button, Input } from "@heroui/react";
import { ExternalLink } from "lucide-react";
import { ambientCatalogLocale } from "@synap-core/types/i18n";
import { formatAbsoluteDate } from "@synap-core/types/value-format";
import { ResourceRowError } from "../../../(admin)/components/resource-row";
import { CopyButton } from "../../copy-button";
import { exportT } from "../export/copy";
import { SendingNote, WhatGoesOut, type PageSending } from "./page-sending";
import { publicVersion } from "./page-sending-model";
import {
  publicFailedWords,
  REFUSED_WORDS,
  type PublicCopy,
} from "./use-public-copy";
import type { PublicSectionView } from "./public-section-model";
import {
  ChangedNote,
  LINE,
  StepAction,
  StepFailure,
  StopButton,
} from "./step-parts";

type Live = Extract<PublicSectionView, { kind: "live" }>;

const onDay = (date: Date) =>
  formatAbsoluteDate(date, Date.now(), { locale: ambientCatalogLocale() });

/** The link shows an older page: a newer version, or changes in none yet. */
export function linkIsOld(view: Live, sending: PageSending | null): boolean {
  return (
    view.behind ||
    (sending?.read.state === "read" &&
      publicVersion(sending.read.data)?.kind === "now")
  );
}

/** "Public links are off in Operations. Ines Marin can allow them." */
export function linksOffWords(
  spaceName: string | null,
  askWho: string | null
): string {
  const t = exportT();
  const off = spaceName
    ? t("share.public.policyOff.named", { space: spaceName })
    : t("share.public.policyOff");
  return `${off} ${
    askWho
      ? t("share.public.policyOff.ask", { who: askWho })
      : t("share.public.policyOff.askOwner")
  }`;
}

/** It is for everyone in the space, said before the press that does it. */
function TurnsOn({
  spaceName,
  updating = false,
}: {
  spaceName: string | null;
  updating?: boolean;
}) {
  const t = exportT();
  const words = updating ? "share.link.updateTurnsOn" : "share.link.turnsOn";
  return (
    <p className={LINE} data-share-turns-on="">
      {spaceName ? t(words, { space: spaceName }) : t(`${words}.unnamed`)}
    </p>
  );
}

/** What the space's owner turned on, turned off again where it was done. */
function SpaceRule({
  copy,
  spaceName,
  on,
}: {
  copy: PublicCopy;
  spaceName: string | null;
  on: boolean;
}) {
  const t = exportT();
  const which = on ? "share.link.rule.off" : "share.link.rule.on";
  return (
    <Button
      size="sm"
      variant="light"
      radius="md"
      className="-ms-3 self-start text-foreground/65"
      isLoading={copy.pending === (on ? "disallow" : "allow")}
      onPress={on ? copy.onTurnOff : copy.onAllow}
    >
      {spaceName ? t(which, { space: spaceName }) : t(`${which}.unnamed`)}
    </Button>
  );
}

export function PublicStep({
  copy,
  sending,
  maySend,
  spaceName,
  note,
  copyFailed,
  onCopyResult,
  onAskStop,
}: {
  copy: PublicCopy;
  /** Null: a document that is not a web page. */
  sending: PageSending | null;
  /** False: the link there is, and Stop, but nothing new goes. */
  maySend: boolean;
  spaceName: string | null;
  /** What whoever opens it sees that its owner should know. */
  note?: ReactNode;
  copyFailed: boolean;
  onCopyResult: (ok: boolean) => void;
  onAskStop: () => void;
}) {
  const t = exportT();
  const { view } = copy;
  const failure = (
    <StepFailure
      words={
        copy.failure ? publicFailedWords(copy.failure, copy.turnedOn) : null
      }
    />
  );
  if (view.kind === "live") {
    return (
      <LiveLink
        copy={copy}
        view={view}
        sending={sending}
        maySend={maySend}
        spaceName={spaceName}
        failure={failure}
        copyFailed={copyFailed}
        onCopyResult={onCopyResult}
        onAskStop={onAskStop}
      />
    );
  }
  if (view.kind !== "off" && view.kind !== "policyOff") return failure;
  const turnsOn = view.kind === "policyOff";
  return (
    <>
      <p className={LINE}>
        {t(sending ? "share.link.explain" : "share.link.explain.text")}
      </p>
      {turnsOn && <TurnsOn spaceName={spaceName} />}
      {sending && <WhatGoesOut sending={sending} />}
      {note}
      {sending && <SendingNote sending={sending} door="public" />}
      {failure}
      <StepAction
        label={t(turnsOn ? "share.link.turnOnCreate" : "share.link.create")}
        busy={copy.pending === "publish"}
        onPress={() =>
          void (turnsOn ? copy.onAllowAndPublish() : copy.onPublish())
        }
      />
      {view.kind === "off" && view.canTurnOff && (
        <SpaceRule copy={copy} spaceName={spaceName} on />
      )}
    </>
  );
}

function LiveLink({
  copy,
  view,
  sending,
  maySend,
  spaceName,
  failure,
  copyFailed,
  onCopyResult,
  onAskStop,
}: {
  copy: PublicCopy;
  view: Live;
  sending: PageSending | null;
  maySend: boolean;
  spaceName: string | null;
  failure: ReactNode;
  copyFailed: boolean;
  onCopyResult: (ok: boolean) => void;
  onAskStop: () => void;
}) {
  const t = exportT();
  const [updated, setUpdated] = useState(false);
  const old = maySend && linkIsOld(view, sending);
  const update = async (publish: () => Promise<boolean>) =>
    setUpdated(await publish());
  return (
    <>
      {old && !view.canUpdate && view.canAllow && (
        <TurnsOn spaceName={spaceName} updating />
      )}
      {old && (
        <ChangedNote
          words={t(sending ? "share.link.changed" : "share.link.changed.text")}
          act={
            (view.canUpdate || view.canAllow) && (
              <Button
                size="sm"
                variant="flat"
                radius="full"
                className="shrink-0"
                isLoading={copy.pending === "publish"}
                onPress={() =>
                  void update(
                    view.canUpdate ? copy.onPublish : copy.onAllowAndPublish
                  )
                }
              >
                {t(
                  view.canUpdate
                    ? "share.link.update"
                    : "share.link.turnOnUpdate"
                )}
              </Button>
            )
          }
        />
      )}
      {view.refusal ? (
        <p className={LINE}>{t(REFUSED_WORDS[view.refusal])}</p>
      ) : old && !view.canUpdate && !view.canAllow ? (
        <p className={LINE}>{linksOffWords(spaceName, view.askWho)}</p>
      ) : null}
      {old && sending && <WhatGoesOut sending={sending} />}
      {sending && <SendingNote sending={sending} door="public" />}
      {!sending && !updated && <TheText copy={copy} view={view} old={old} />}
      {/* An older pod, which does not say: offered, as it may have changed. */}
      {!sending && !updated && !old && !view.text && view.canUpdate && (
        <Button
          size="sm"
          variant="flat"
          radius="full"
          className="self-start"
          isLoading={copy.pending === "publish"}
          onPress={() => void update(copy.onPublish)}
        >
          {t("share.link.update")}
        </Button>
      )}
      {!old && updated && (
        <p className={LINE} data-share-updated="">
          {t(sending ? "share.link.updated" : "share.link.updated.text")}
        </p>
      )}
      {view.pagesOff && (
        <p className="type-meta leading-relaxed text-status-stale">
          {t("share.public.pagesOff")}
        </p>
      )}
      {failure}
      <TheLink
        copy={copy}
        view={view}
        copyFailed={copyFailed}
        onCopyResult={onCopyResult}
      />
      <StopButton onPress={onAskStop} />
      {view.canTurnOff && <SpaceRule copy={copy} spaceName={spaceName} on />}
      {!view.canUpdate && view.canAllow && !old && (
        <SpaceRule copy={copy} spaceName={spaceName} on={false} />
      )}
    </>
  );
}

/** How a document's text behind the link stands: of the text only, never its name. */
function TheText({
  copy,
  view,
  old,
}: {
  copy: PublicCopy;
  view: Live;
  old: boolean;
}) {
  const t = exportT();
  if (view.text === "unread") {
    return (
      <ResourceRowError
        compact
        message={t("share.link.text.unread")}
        onRetry={copy.onRetry}
      />
    );
  }
  const date = view.publishedAt ? onDay(view.publishedAt) : null;
  const words = old
    ? date && t("share.link.copyOf", { date })
    : view.text === "same" || view.text === "release" || view.text === "held"
      ? t(`share.link.text.${view.text}`)
      : date && t("share.link.copyOf.unsure", { date });
  return words ? (
    <p className={LINE} data-share-text={old ? "changed" : view.text}>
      {words}
    </p>
  ) : null;
}

/** The link to copy, or why it is not here. */
function TheLink({
  copy,
  view,
  copyFailed,
  onCopyResult,
}: {
  copy: PublicCopy;
  view: Live;
  copyFailed: boolean;
  onCopyResult: (ok: boolean) => void;
}) {
  const t = exportT();
  if (!view.link) {
    if (view.linkState === "failed") {
      return (
        <ResourceRowError
          compact
          message={t("share.public.link.unread")}
          onRetry={copy.onRetry}
        />
      );
    }
    return (
      <p
        className={LINE}
        role={view.linkState === "loading" ? "status" : undefined}
        data-share-no-link={view.linkState}
      >
        {t(
          view.linkState === "loading"
            ? "share.public.link.checking"
            : view.linkState === "elsewhere"
              ? "share.public.link.elsewhere"
              : view.noAddress
                ? "share.public.link.noAddress"
                : view.canUpdate
                  ? "share.link.notKept"
                  : "share.link.notKept.closed"
        )}
      </p>
    );
  }
  return (
    <>
      <Input
        size="sm"
        isReadOnly
        aria-label={t("share.public.title")}
        value={view.link}
        onFocus={(event) => (event.target as HTMLInputElement).select()}
        endContent={
          <Button
            as="a"
            href={view.link}
            target="_blank"
            rel="noopener"
            isIconOnly
            size="sm"
            variant="light"
            radius="md"
            aria-label={t("share.link.open")}
            title={t("share.link.open")}
          >
            <ExternalLink className="h-4 w-4" aria-hidden />
          </Button>
        }
      />
      <CopyButton
        text={view.link}
        label={t("share.link.copy")}
        copiedLabel={t("share.link.copied")}
        size="md"
        variant="solid"
        color="primary"
        className="w-full"
        onResult={onCopyResult}
      />
      <StepFailure words={copyFailed ? t("share.link.copyByHand") : null} />
      {view.once && (
        <p className={LINE} data-public-link-once="">
          {t("share.public.link.once")}
        </p>
      )}
    </>
  );
}
