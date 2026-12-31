"use client";

/**
 * Share › people, one step past the list: invite somebody, or one person who
 * has the page: send them the new version, copy their link, stop. State and
 * acts are `usePagePeople`; the confirm of Stop is a step of its own.
 */

import { useState, type ReactNode } from "react";
import { Button, Checkbox, Input } from "@heroui/react";
import { CalendarPlus, CircleSlash } from "lucide-react";
import { ambientCatalogLocale } from "@synap-core/types/i18n";
import { formatAbsoluteDate } from "@synap-core/types/value-format";
import { CopyButton } from "../../copy-button";
import { exportT, type ExportCopyKey } from "../export/copy";
import {
  heldEndOf,
  standingOf,
  type PagePerson,
  type PersonStanding,
} from "./page-people-model";
import { SendingNote, WhatGoesOut, type PageSending } from "./page-sending";
import { personVersion } from "./page-sending-model";
import { validEmail } from "./person-share-model";
import { ChangedNote, LINE, StepAction, StepFailure } from "./step-parts";
import { peopleFailedWords, type PagePeople } from "./use-page-people";

const onDay = (date: Date | string) =>
  formatAbsoluteDate(new Date(date), Date.now(), {
    locale: ambientCatalogLocale(),
  });

const STATUS_WORDS = {
  joined: "share.page.status.joined",
  invited: "share.person.list.invited",
  invite_expired: "share.page.status.inviteExpired",
  expired: "share.page.status.expired",
  blocked: "share.page.status.blocked",
} as const satisfies Record<PersonStanding, ExportCopyKey>;

/** They have the page as it was: a newer version, or changes in none yet. */
export function personIsBehind(
  person: PagePerson,
  allowed: boolean,
  sending: PageSending
): boolean {
  const changed =
    sending.read.state === "read" &&
    personVersion(sending.read.data)?.kind === "now";
  return (
    (person.behind || changed) &&
    allowed &&
    standingOf(person, allowed) !== "expired"
  );
}

/** How they stand, for their row: "Can open it · until 3 Jan". */
export function personLine(person: PagePerson, allowed: boolean): string {
  const t = exportT();
  const standing = standingOf(person, allowed);
  return [
    t(STATUS_WORDS[standing]),
    ...(person.expiresAt && standing !== "expired"
      ? [t("share.page.status.until", { date: onDay(person.expiresAt) })]
      : []),
  ].join(" · ");
}

const INVALID_DATE_WORDS = {
  until: "share.page.until.past",
  untilUnfinished: "share.page.until.unfinished",
} as const;

export function InviteStep({
  people,
  listed,
  sending,
  note,
  onInvite,
}: {
  people: PagePeople;
  listed: readonly PagePerson[];
  sending: PageSending;
  /** What they see otherwise than here. */
  note?: ReactNode;
  onInvite: (input: { unfinished: boolean }) => void;
}) {
  const t = exportT();
  const [dated, setDated] = useState(people.until !== "");
  // Somebody who has the page already, until a day.
  const held = heldEndOf(people.email, listed, Date.now());
  const badDate =
    people.invalid === "until" || people.invalid === "untilUnfinished"
      ? people.invalid
      : null;
  return (
    <form
      className="flex w-full flex-col gap-3"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        const date =
          event.currentTarget.querySelector<HTMLInputElement>(
            'input[type="date"]'
          );
        onInvite({ unfinished: date?.validity.badInput ?? false });
      }}
    >
      <Input
        type="email"
        aria-label={t("share.person.email")}
        placeholder={t("share.person.email")}
        value={people.email}
        onValueChange={people.onEmail}
        isInvalid={people.invalid === "email"}
        errorMessage={
          people.invalid === "email" ? t("share.person.invalid") : undefined
        }
        autoComplete="off"
      />
      {dated || held ? (
        <>
          <Input
            type="date"
            size="sm"
            label={t("share.invite.until")}
            labelPlacement="outside-left"
            value={people.until}
            onValueChange={people.onUntil}
            isInvalid={badDate !== null}
            description={
              held && people.until === "" && !people.noEnd
                ? t("share.page.until.held", { date: onDay(held) })
                : undefined
            }
            errorMessage={badDate ? t(INVALID_DATE_WORDS[badDate]) : undefined}
          />
          {held && people.until === "" && (
            <Checkbox
              size="sm"
              isSelected={people.noEnd}
              onValueChange={people.onNoEnd}
            >
              {t("share.page.until.noEnd")}
            </Checkbox>
          )}
        </>
      ) : (
        <Button
          size="sm"
          variant="light"
          radius="md"
          className="self-start"
          startContent={<CalendarPlus className="h-4 w-4" aria-hidden />}
          onPress={() => setDated(true)}
        >
          {t("share.invite.until.add")}
        </Button>
      )}
      <p className={LINE}>{t("share.invite.explain")}</p>
      <WhatGoesOut sending={sending} />
      {note}
      <SendingNote sending={sending} door="person" />
      {people.pending?.act === "invite" && !sending.saving && (
        <p className={LINE} role="status">
          {t("share.sends.inviting")}
        </p>
      )}
      <StepFailure
        words={people.failure ? peopleFailedWords(people.failure) : null}
      />
      <StepAction
        submit
        label={t("share.invite.send")}
        busy={people.pending?.act === "invite"}
        isDisabled={!validEmail(people.email.trim())}
      />
    </form>
  );
}

/** What their step says of them, when nothing just happened there. */
const STANDING_WORDS = {
  joined: "share.person.newest",
  invited: "share.person.waiting",
  invite_expired: "share.person.inviteExpired",
  expired: "share.person.ended",
  blocked: "share.page.status.blocked",
} as const satisfies Record<PersonStanding, ExportCopyKey>;

export function PersonStep({
  person,
  allowed,
  people,
  sending,
  maySend,
  copyFailed,
  onCopyResult,
  onInviteAgain,
  onAskStop,
}: {
  person: PagePerson;
  /** The space lets its pages be shared with people outside it. */
  allowed: boolean;
  people: PagePeople;
  sending: PageSending;
  maySend: boolean;
  copyFailed: boolean;
  onCopyResult: (ok: boolean) => void;
  onInviteAgain: () => void;
  onAskStop: () => void;
}) {
  const t = exportT();
  const standing = standingOf(person, allowed);
  const behind = maySend && personIsBehind(person, allowed, sending);
  const outcome =
    people.outcome?.email === person.email ? people.outcome : null;
  const link = theirLink(person, standing, people);
  /** The link is what is asked of the sender: no email is known to have gone. */
  const mustCopy = outcome?.kind === "copyLink" && link !== null;
  const send = (label: ExportCopyKey) => (
    <Button
      size="sm"
      variant="flat"
      radius="full"
      className="shrink-0"
      isLoading={people.pending?.act === "send"}
      onPress={() => void people.onSend(person)}
    >
      {t(label)}
    </Button>
  );
  return (
    <>
      {person.name && <p className={`${LINE} break-words`}>{person.email}</p>}
      {standing === "invite_expired" ? (
        <ChangedNote
          words={t("share.person.inviteExpired")}
          act={maySend && send("share.person.inviteAgain")}
        />
      ) : behind ? (
        <ChangedNote
          words={t("share.person.old")}
          act={send("share.person.sendNew")}
        />
      ) : (
        <p className={LINE} data-share-standing={standing}>
          {outcome?.words ??
            t(
              // Said to have the newest only when that is known.
              standing === "joined" && sending.read.state !== "read"
                ? "share.page.status.joined"
                : STANDING_WORDS[standing]
            )}
        </p>
      )}
      {person.expiresAt && standing !== "expired" && (
        <p className={LINE}>
          {t("share.person.until", { date: onDay(person.expiresAt) })}
        </p>
      )}
      {standing === "expired" && maySend && allowed && (
        <Button
          size="sm"
          variant="flat"
          radius="md"
          className="self-start"
          onPress={onInviteAgain}
        >
          {t("share.person.inviteAgain")}
        </Button>
      )}
      <SendingNote sending={sending} door="person" />
      <StepFailure
        words={people.failure ? peopleFailedWords(people.failure) : null}
      />
      {link && (
        <CopyButton
          text={link}
          label={t("share.person.copyTheirs")}
          copiedLabel={t("share.link.copied")}
          size={mustCopy ? "md" : "sm"}
          variant={mustCopy ? "solid" : "light"}
          color={mustCopy ? "primary" : "default"}
          className={mustCopy ? "w-full" : "self-start"}
          onResult={onCopyResult}
        />
      )}
      {link && copyFailed && (
        <>
          <StepFailure words={t("share.page.link.copyFailed")} />
          <Input
            size="sm"
            isReadOnly
            aria-label={t("share.page.link.field", { email: person.email })}
            value={link}
            onFocus={(event) => (event.target as HTMLInputElement).select()}
          />
        </>
      )}
      {!link && standing === "invited" && (
        <p className={LINE} data-share-no-link="">
          {t("share.person.linkGone")}
        </p>
      )}
      <Button
        size="sm"
        color="danger"
        variant="light"
        radius="md"
        className="self-start"
        startContent={<CircleSlash className="h-4 w-4" aria-hidden />}
        data-share-stop=""
        onPress={onAskStop}
      >
        {t("share.public.stop")}
      </Button>
    </>
  );
}

/**
 * The address to give them again: the page's own, once they joined (only they
 * open it); before that their invitation, while it is still here.
 */
function theirLink(
  person: PagePerson,
  standing: PersonStanding,
  people: PagePeople
): string | null {
  if (standing === "joined") {
    return new URL(
      `/shared/${encodeURIComponent(person.shareId)}`,
      window.location.origin
    ).toString();
  }
  return standing === "invited"
    ? (people.links.find((l) => l.email === person.email)?.url ?? null)
    : null;
}

/** For good: said, then the one press. Back is the way out. */
export function StopPersonStep({
  person,
  people,
  onStop,
}: {
  person: PagePerson;
  people: PagePeople;
  onStop: () => void;
}) {
  const t = exportT();
  return (
    <>
      <p className={LINE}>
        {t("share.person.stop.consequence", {
          name: person.name ?? person.email,
        })}
      </p>
      <StepFailure
        words={people.failure ? peopleFailedWords(people.failure) : null}
      />
      <StepAction
        label={t("share.public.stop.confirm")}
        ends
        busy={people.pending?.act === "stop"}
        onPress={onStop}
      />
    </>
  );
}
