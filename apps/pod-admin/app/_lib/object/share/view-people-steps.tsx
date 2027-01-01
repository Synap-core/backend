"use client";

/**
 * Share › people, for a VIEW, one step past the list: share it with an
 * address, or one person who has a copy: send the view as it is now, copy
 * their link, stop. Somebody on this pod sees the view live and anybody else
 * gets a copy: the POD says which, and it is said before the button that does
 * it. State and acts are `usePersonShare`.
 *
 * Adding somebody opens the WHOLE space to them, so it is never what Enter
 * does, and a copy stands beside it as the smaller choice, filled.
 */

import { Button, Input } from "@heroui/react";
import { ambientCatalogLocale } from "@synap-core/types/i18n";
import { formatAbsoluteDate } from "@synap-core/types/value-format";
import { ResourceRowError } from "../../../(admin)/components/resource-row";
import { CopyButton } from "../../copy-button";
import { exportT, type ExportCopyKey } from "../export/copy";
import {
  copyOf,
  copyWords,
  standingWords,
  type ViewCopyHolder,
  type ViewStanding,
} from "./person-share-model";
import {
  ChangedNote,
  LINE,
  StepAction,
  StepFailure,
  StopButton,
  TheirLink,
  theirPage,
} from "./step-parts";
import { viewFailedWords, type PersonShare } from "./use-person-share";

const onDay = (date: Date | string) =>
  formatAbsoluteDate(new Date(date), Date.now(), {
    locale: ambientCatalogLocale(),
  });

const STATUS_WORDS = {
  joined: "share.page.status.joined",
  invited: "share.person.list.invited",
  invite_expired: "share.page.status.inviteExpired",
} as const satisfies Record<ViewCopyHolder["status"], ExportCopyKey>;

/** How they stand, for their row: "Can open it · Copy of 30 Dec". */
export function holderLine(holder: ViewCopyHolder): string {
  const t = exportT();
  return [
    t(STATUS_WORDS[holder.status]),
    ...(holder.sharedAt
      ? [t("share.view.list.on", { date: onDay(holder.sharedAt) })]
      : []),
  ].join(" · ");
}

export function ViewInviteStep({
  person,
  holders,
  link,
  linkFailed,
  onLinkCopied,
  onSend,
}: {
  person: PersonShare;
  holders: readonly ViewCopyHolder[];
  /** The view's own address: all somebody who sees it live needs. */
  link: string;
  linkFailed: boolean;
  onLinkCopied: (ok: boolean) => void;
  onSend: () => void;
}) {
  const t = exportT();
  const { standing, outcome } = person;
  const email = person.email.trim();
  const has = holders.some((h) => h.email === email.toLowerCase());
  return (
    <form
      className="flex w-full flex-col gap-3"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        onSend();
      }}
    >
      <Input
        type="email"
        aria-label={t("share.person.email")}
        placeholder={t("share.person.email")}
        value={person.email}
        onValueChange={person.onEmail}
        isInvalid={person.invalid}
        errorMessage={person.invalid ? t("share.person.invalid") : undefined}
        autoComplete="off"
      />
      {standing.state === "none" && (
        <p className={LINE}>{t("share.view.explain")}</p>
      )}
      {standing.state === "checking" && (
        <p className={LINE} role="status">
          {t("share.view.checking", { email })}
        </p>
      )}
      {standing.state === "failed" && (
        <ResourceRowError
          compact
          message={t("share.view.unread", { email })}
          onRetry={person.onRetry}
        />
      )}
      {standing.state === "often" && (
        <p className={LINE} role="status">
          {t("share.view.failed.often")}
        </p>
      )}
      {/* What adding them came to, said over how they stand now. */}
      {outcome && <p className={LINE}>{outcome.words}</p>}
      <StepFailure
        words={person.failure ? viewFailedWords(person.failure) : null}
      />
      {standing.state === "read" && (
        <Standing
          person={person}
          standing={standing.standing}
          email={email}
          has={has}
          link={link}
          onLinkCopied={onLinkCopied}
        />
      )}
      <StepFailure words={linkFailed ? t("share.link.copyFailed") : null} />
    </form>
  );
}

function Standing({
  person,
  standing,
  email,
  has,
  link,
  onLinkCopied,
}: {
  person: PersonShare;
  standing: ViewStanding;
  email: string;
  /** They hold a copy already: sending again replaces it. */
  has: boolean;
  link: string;
  onLinkCopied: (ok: boolean) => void;
}) {
  const t = exportT();
  const copy = copyOf(standing);
  const add = standing.mode === "live_blocked" ? standing.add : null;
  return (
    <>
      {/* Announced: it is what the next press does. */}
      <div
        role="status"
        className="flex flex-col gap-1"
        data-person-standing={standing.mode}
      >
        {standingWords(standing, email, t).map((words, i) => (
          <p
            key={words}
            className={
              i === 0 ? "type-meta leading-relaxed text-foreground" : LINE
            }
          >
            {words}
          </p>
        ))}
      </div>
      {standing.mode === "live" && (
        <CopyButton
          text={link}
          label={t("share.link.copy")}
          copiedLabel={t("share.link.copied")}
          size="md"
          variant="solid"
          color="primary"
          className="w-full"
          onResult={onLinkCopied}
        />
      )}
      {add && standing.mode === "live_blocked" && (
        <Button
          color={copy ? "default" : "primary"}
          variant={copy ? "bordered" : "solid"}
          radius="md"
          fullWidth
          isLoading={person.pending === "add"}
          onPress={person.onAdd}
        >
          {t("share.view.blocked.add", { space: standing.space.name })}
        </Button>
      )}
      {copy && (
        <>
          <div className="flex flex-col gap-1" data-person-copy="">
            {[
              ...(standing.mode === "live_blocked"
                ? [t("share.view.blocked.orCopy")]
                : []),
              ...copyWords(copy, has, t),
            ].map((words) => (
              <p key={words} className={LINE}>
                {words}
              </p>
            ))}
          </div>
          <StepAction
            submit
            label={t("share.view.copy.send")}
            busy={person.pending === "send"}
          />
        </>
      )}
    </>
  );
}

export function HolderStep({
  holder,
  person,
  copyFailed,
  onCopyResult,
  onSendAgain,
  onAskStop,
}: {
  holder: ViewCopyHolder;
  person: PersonShare;
  copyFailed: boolean;
  onCopyResult: (ok: boolean) => void;
  /** Through the field: what the new copy holds is said first. */
  onSendAgain: () => void;
  onAskStop: () => void;
}) {
  const t = exportT();
  const { status } = holder;
  const outcome =
    person.outcome?.email === holder.email ? person.outcome : null;
  const link =
    status === "joined"
      ? theirPage(holder.shareId)
      : status === "invited"
        ? (person.links.find((l) => l.email === holder.email)?.url ?? null)
        : null;
  const again = (label: ExportCopyKey) => (
    <Button
      size="sm"
      variant="flat"
      radius="full"
      className="shrink-0 self-start"
      onPress={onSendAgain}
    >
      {t(label)}
    </Button>
  );
  return (
    <>
      {holder.name && <p className={`${LINE} break-words`}>{holder.email}</p>}
      {status === "invite_expired" ? (
        <ChangedNote
          words={t("share.person.inviteExpired")}
          act={again("share.person.inviteAgain")}
        />
      ) : (
        <>
          <p className={LINE} data-share-standing={status}>
            {outcome?.words ??
              [
                ...(status === "invited" ? [t("share.person.waiting")] : []),
                holder.sharedAt
                  ? t("share.view.holds", { date: onDay(holder.sharedAt) })
                  : t("share.view.holds.undated"),
              ].join(" ")}
          </p>
          {!outcome && again("share.view.again")}
        </>
      )}
      <TheirLink
        link={link}
        email={holder.email}
        mustCopy={outcome?.kind === "copyLink"}
        gone={status === "invited"}
        copyFailed={copyFailed}
        onCopyResult={onCopyResult}
      />
      <StopButton onPress={onAskStop} />
    </>
  );
}
