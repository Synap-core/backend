"use client";

/**
 * Share › a made page › with a person: invite ONE person by email to read ONE
 * version of the page, see who it is shared with, send them the new version,
 * and stop. Its pure half is `page-people-model.ts`; the doors are the pod's
 * (`shares.sharePage`, `updatePage`, `unsharePage`, `listPageShares`).
 *
 * What it says plainly, because the person would otherwise assume the reverse:
 *   - no email is sent today: the invite link is here, ONCE, to send by hand;
 *   - a page made again changes nothing for them until it is sent;
 *   - stopping closes the page for them, and a copy already open in their
 *     browser cannot be taken back.
 *
 * An end date is optional; the pod checks it each time the page is opened.
 *
 * ONE state per page, held OUTSIDE the popover (`usePagePeople`, from
 * `WithShare`), like the Public copy section: the once-shown link outlives a
 * panel that closes. Each row's two acts sit behind its one ⋯.
 */

import { useCallback, useId, useState } from "react";
import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
  Input,
} from "@heroui/react";
import { MoreHorizontal } from "lucide-react";
import { ambientCatalogLocale } from "@synap-core/types/i18n";
import { formatAbsoluteDate } from "@synap-core/types/value-format";
import { trpc } from "../../../../lib/trpc";
import { ResourceRowError } from "../../../(admin)/components/resource-row";
import { CopyButton } from "../../copy-button";
import { exportT, type ExportCopyKey } from "../export/copy";
import {
  PEOPLE_SHOWN,
  endDateOf,
  endDateToSend,
  pageInviteOf,
  peopleFailureOf,
  peopleReadOf,
  type PageInvite,
  type PagePerson,
  type PeopleFailure,
  type PeopleRead,
} from "./page-people-model";
import { inviteLinkPath, validEmail } from "./person-share-model";

type Pending = { act: "invite" } | { act: "send" | "stop"; shareId: string };

export interface PagePeople {
  read: PeopleRead;
  email: string;
  /** The end date typed (`YYYY-MM-DD`), or empty: until Stop. */
  until: string;
  invalid: "email" | "until" | null;
  pending: Pending | null;
  failure: PeopleFailure | null;
  invite: PageInvite | null;
  /** The person whose Stop is being confirmed. */
  stopping: string | null;
  /** Somebody was just stopped: what that does not undo is said. */
  stopped: boolean;
  onOpen: () => void;
  onRetry: () => void;
  onEmail: (value: string) => void;
  onUntil: (value: string) => void;
  onInvite: () => void;
  onSend: (person: PagePerson) => void;
  onAskStop: (shareId: string | null) => void;
  onStop: (person: PagePerson) => void;
  onCopyResult: (ok: boolean) => void;
}

/** The section's reads and acts for a made page; asks nothing when `enabled` is false. */
export function usePagePeople(
  documentId: string,
  say: (words: string) => void,
  { enabled }: { enabled: boolean }
): PagePeople {
  const t = exportT();
  const [opened, setOpened] = useState(false);
  const [email, setEmail] = useState("");
  const [until, setUntil] = useState("");
  const [invalid, setInvalid] = useState<PagePeople["invalid"]>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [failure, setFailure] = useState<PeopleFailure | null>(null);
  const [stopping, setStopping] = useState<string | null>(null);
  const [stopped, setStopped] = useState(false);
  // For the page it was made for (`usePublicCopy`, the same reason).
  const [handed, setHanded] = useState<{
    documentId: string;
    invite: PageInvite;
  } | null>(null);
  const asked = enabled && opened;
  const list = trpc.shares.listPageShares.useQuery(
    { documentId },
    { enabled: asked, retry: false }
  );
  const share = trpc.shares.sharePage.useMutation();
  const update = trpc.shares.updatePage.useMutation();
  const unshare = trpc.shares.unsharePage.useMutation();

  /** One act at a time; its failure kept as a line, the list read again. */
  const run = async (what: Pending, act: () => Promise<string>) => {
    if (pending) return;
    setPending(what);
    setFailure(null);
    setStopped(false);
    try {
      say(await act());
    } catch (error) {
      const why =
        error instanceof NoVersion
          ? "noVersion"
          : peopleFailureOf(error, what.act === "invite" ? "invite" : "act");
      setFailure(why);
      say(t(FAILED_WORDS[why]));
    }
    // A failed re-read shows as the list's own failure.
    await list.refetch();
    setPending(null);
  };

  /** The page as the pod has it now: its newest version, the one just made. */
  const readNow = async () => {
    const { data } = await list.refetch();
    if (!data?.latestVersion) throw new NoVersion();
    return { versionId: data.latestVersion.id, people: data.people };
  };

  return {
    read: peopleReadOf({ asked, data: list.data, error: list.error }),
    email,
    until,
    invalid,
    pending,
    failure,
    invite: handed?.documentId === documentId ? handed.invite : null,
    stopping,
    stopped,
    onOpen: useCallback(() => {
      setOpened(true);
      setStopping(null);
      setFailure(null);
      setStopped(false);
    }, []),
    onRetry: () => void list.refetch(),
    onEmail: (value) => {
      setEmail(value);
      setInvalid(null);
    },
    onUntil: (value) => {
      setUntil(value);
      setInvalid(null);
    },
    onInvite: () => {
      const address = email.trim();
      if (!validEmail(address)) {
        setInvalid("email");
        return;
      }
      const end = endDateOf(until, Date.now());
      if (!end.ok) {
        setInvalid("until");
        return;
      }
      void run({ act: "invite" }, async () => {
        const { versionId, people } = await readNow();
        const result = await share.mutateAsync({
          documentId,
          versionId,
          email: address,
          expiresAt: endDateToSend(end.at, address, people, Date.now()),
        });
        const invite = pageInviteOf(result, address);
        setHanded({ documentId, invite });
        setEmail("");
        setUntil("");
        return t(INVITE_WORDS[invite.kind], { email: invite.email });
      });
    },
    onSend: (person) =>
      void run({ act: "send", shareId: person.shareId }, async () => {
        const { versionId } = await readNow();
        await update.mutateAsync({ shareId: person.shareId, versionId });
        return t("share.page.sentVersion", { email: person.email });
      }),
    onAskStop: (shareId) => {
      setStopping(shareId);
      setStopped(false);
    },
    onStop: ({ shareId, email: stoppedEmail }) =>
      void run({ act: "stop", shareId }, async () => {
        await unshare.mutateAsync({ shareId });
        setStopping(null);
        // Their link is dead with it: never left there to copy. Somebody
        // else's, shown once, stays.
        setHanded((h) => (h?.invite.email === stoppedEmail ? null : h));
        setStopped(true);
        return t("share.page.stopped");
      }),
    onCopyResult: (ok) =>
      say(t(ok ? "share.person.copyLink.copied" : "share.link.copyFailed")),
  };
}

/** The pod holds no version of the page to send. */
class NoVersion extends Error {}

const FAILED_WORDS = {
  changed: "share.page.failed.changed",
  noVersion: "share.page.failed.noVersion",
  invite: "share.page.failed.invite",
  act: "share.page.failed.act",
} as const satisfies Record<PeopleFailure, ExportCopyKey>;

const INVITE_WORDS = {
  emailed: "share.page.emailed",
  copyLink: "share.page.copyLink",
  alreadyInvited: "share.page.alreadyInvited",
  joined: "share.page.joined",
  proposed: "share.person.proposed",
} as const satisfies Record<PageInvite["kind"], ExportCopyKey>;

const STATUS_WORDS = {
  joined: "share.page.status.joined",
  invited: "share.person.list.invited",
  invite_expired: "share.page.status.inviteExpired",
  expired: "share.page.status.expired",
} as const satisfies Record<PagePerson["status"], ExportCopyKey>;

const LINE = "type-meta leading-relaxed text-foreground/65";

export function PagePeopleSection({ people }: { people: PagePeople }) {
  const t = exportT();
  const headingId = useId();
  const { read } = people;
  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col items-start gap-2"
      data-page-people={read.state}
    >
      <h2 id={headingId} className="type-caption font-medium text-foreground">
        {t("share.person.title")}
      </h2>
      {(read.state === "idle" || read.state === "loading") && (
        <p className={LINE} role="status">
          {t("share.page.checking")}
        </p>
      )}
      {read.state === "failed" && (
        <ResourceRowError
          compact
          message={t("share.page.unread")}
          onRetry={people.onRetry}
        />
      )}
      {read.state === "refused" && (
        <p className={LINE}>
          {t(
            read.why === "noSpace"
              ? "share.page.noSpace"
              : "share.page.notAllowed"
          )}
        </p>
      )}
      {read.state === "read" && (
        <>
          {read.data.allowed ? (
            <InviteForm people={people} />
          ) : (
            <p className={LINE}>{t("share.person.refused.policy")}</p>
          )}
          {people.failure && (
            <p className="type-meta leading-relaxed text-danger" role="alert">
              {t(FAILED_WORDS[people.failure])}
            </p>
          )}
          {people.invite && <InviteLine people={people} />}
          {people.stopped && (
            <p className={LINE} data-page-stopped="">
              {t("share.page.stopped")}
            </p>
          )}
          <PeopleRows people={people} listing={read.data} />
        </>
      )}
    </section>
  );
}

function InviteForm({ people }: { people: PagePeople }) {
  const t = exportT();
  return (
    <>
      <p className={LINE}>{t("share.page.explain")}</p>
      <form
        className="flex w-full flex-col items-start gap-2"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          people.onInvite();
        }}
      >
        <Input
          type="email"
          size="sm"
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
        {/* The rest of the form once there is somebody to invite. */}
        {people.email.trim() !== "" && (
          <>
            <Input
              type="date"
              size="sm"
              label={t("share.page.until")}
              labelPlacement="outside-left"
              value={people.until}
              onValueChange={people.onUntil}
              isInvalid={people.invalid === "until"}
              description={
                people.until === "" ? t("share.page.until.none") : undefined
              }
              errorMessage={
                people.invalid === "until"
                  ? t("share.page.until.past")
                  : undefined
              }
            />
            {/* Quiet: Copy link is the sections' one filled act. */}
            <Button
              type="submit"
              size="sm"
              variant="flat"
              radius="md"
              isLoading={people.pending?.act === "invite"}
            >
              {t("share.person.invite")}
            </Button>
          </>
        )}
      </form>
    </>
  );
}

function InviteLine({ people }: { people: PagePeople }) {
  const t = exportT();
  const invite = people.invite!;
  return (
    <div
      className="flex flex-col items-start gap-2"
      data-page-invite={invite.kind}
    >
      <p className={LINE}>
        {t(INVITE_WORDS[invite.kind], { email: invite.email })}
      </p>
      {invite.kind === "copyLink" && invite.token && (
        <CopyButton
          text={new URL(
            inviteLinkPath(invite.token),
            window.location.origin
          ).toString()}
          label={t("share.person.copyLink.copy")}
          copiedLabel={t("share.person.copyLink.copied")}
          variant="flat"
          onResult={people.onCopyResult}
        />
      )}
    </div>
  );
}

function PeopleRows({
  people,
  listing,
}: {
  people: PagePeople;
  listing: Extract<PeopleRead, { state: "read" }>["data"];
}) {
  const t = exportT();
  const [all, setAll] = useState(false);
  const rows = listing.people;
  if (rows.length === 0) {
    return <p className={LINE}>{t("share.person.list.none")}</p>;
  }
  const shown = all ? rows : rows.slice(0, PEOPLE_SHOWN);
  return (
    <>
      <ul className="flex w-full flex-col gap-1">
        {shown.map((p) => (
          <li key={p.shareId} data-page-person={p.status}>
            {people.stopping === p.shareId ? (
              <ConfirmStop person={p} people={people} />
            ) : (
              <PersonLine
                person={p}
                people={people}
                canSend={listing.allowed}
              />
            )}
          </li>
        ))}
      </ul>
      {rows.length > shown.length && (
        <Button size="sm" variant="light" onPress={() => setAll(true)}>
          {t("share.page.showAll", { n: rows.length })}
        </Button>
      )}
      {all && listing.truncated && (
        <p className={LINE}>{t("share.page.truncated", { n: rows.length })}</p>
      )}
    </>
  );
}

function PersonLine({
  person,
  people,
  canSend,
}: {
  person: PagePerson;
  people: PagePeople;
  canSend: boolean;
}) {
  const t = exportT();
  const name = person.name ?? person.email;
  const behind = person.behind && canSend && person.status !== "expired";
  return (
    <div className="type-meta flex items-center gap-2">
      <span
        className="min-w-0 flex-1 truncate text-foreground"
        title={person.email}
      >
        {name}
      </span>
      <span className="shrink-0 text-foreground/65">
        {t(behind ? "share.page.status.behind" : STATUS_WORDS[person.status])}
        {person.expiresAt && person.status !== "expired" && (
          <>
            {" · "}
            {t("share.page.status.until", {
              date: formatAbsoluteDate(new Date(person.expiresAt), Date.now(), {
                locale: ambientCatalogLocale(),
              }),
            })}
          </>
        )}
      </span>
      <Dropdown placement="bottom-end">
        <DropdownTrigger>
          <Button
            isIconOnly
            size="sm"
            variant="light"
            radius="md"
            aria-label={t("share.page.more", { name })}
            isLoading={
              people.pending !== null &&
              people.pending.act !== "invite" &&
              people.pending.shareId === person.shareId
            }
          >
            <MoreHorizontal className="h-4 w-4" aria-hidden />
          </Button>
        </DropdownTrigger>
        <DropdownMenu aria-label={t("share.page.more", { name })}>
          {[
            ...(behind
              ? [
                  <DropdownItem
                    key="send"
                    onPress={() => people.onSend(person)}
                  >
                    {t("share.page.sendVersion")}
                  </DropdownItem>,
                ]
              : []),
            <DropdownItem
              key="stop"
              className="text-danger"
              onPress={() => people.onAskStop(person.shareId)}
            >
              {t("share.public.stop")}
            </DropdownItem>,
          ]}
        </DropdownMenu>
      </Dropdown>
    </div>
  );
}

/** Stop is for good, and does less than it sounds: both said before the press. */
function ConfirmStop({
  person,
  people,
}: {
  person: PagePerson;
  people: PagePeople;
}) {
  const t = exportT();
  return (
    <div role="group" className="flex flex-col items-start gap-2 py-1">
      <p className="type-meta font-medium text-foreground">
        {t("share.page.stop.question", { name: person.name ?? person.email })}
      </p>
      <p className={LINE}>{t("share.page.stop.consequence")}</p>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="bordered"
          radius="md"
          autoFocus
          onPress={() => people.onAskStop(null)}
        >
          {t("share.public.stop.cancel")}
        </Button>
        <Button
          size="sm"
          color="danger"
          variant="flat"
          radius="md"
          isLoading={people.pending?.act === "stop"}
          onPress={() => people.onStop(person)}
        >
          {t("share.public.stop.confirm")}
        </Button>
      </div>
    </div>
  );
}
