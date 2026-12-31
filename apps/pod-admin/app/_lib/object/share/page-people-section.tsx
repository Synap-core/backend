"use client";

/**
 * Share › a web page › with a person: invite ONE person by email to read ONE
 * version of the page, see who it is shared with, send them the new version,
 * and stop. Its pure half is `page-people-model.ts`; the doors are the pod's
 * (`shares.sharePage`, `updatePage`, `unsharePage`, `listPageShares`).
 *
 * What it says plainly, because the person would otherwise assume the reverse:
 *   - whether the invitation was emailed, as the pod answered it. When it
 *     can't say so (it has no way to send, nobody answered, it did not go) the
 *     invite link is here, ONCE, to send by hand;
 *   - emailed or not, the link is kept per address while the page is open, in
 *     that person's ⋯ (an email can land in spam);
 *   - only who joined can open it: an invited person is said to be invited;
 *   - a page made again changes nothing for them until it is sent;
 *   - stopping closes the page for them, and a copy already open in their
 *     browser cannot be taken back.
 *
 * An end date is optional; the pod checks it each time the page is opened.
 *
 * ONE state per page, held OUTSIDE the popover (`usePagePeople`, from
 * `WithShare`), like the Public copy section: the once-shown link outlives a
 * panel that closes. A row's acts sit behind its one ⋯.
 */

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  Button,
  Checkbox,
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
  heldEndOf,
  pageInviteOf,
  peopleFailureOf,
  peopleReadOf,
  personAt,
  standingOf,
  type PageInvite,
  type PagePerson,
  type PeopleFailure,
  type PeopleRead,
  type PersonStanding,
} from "./page-people-model";
import {
  PageChanged,
  PageNotRead,
  PageNotSaved,
  SentVersion,
  type PageSending,
} from "./page-sending";
import { isShownChanged, personVersion } from "./page-sending-model";
import { inviteLinkPath, validEmail } from "./person-share-model";

type Pending = { act: "invite" } | { act: "send" | "stop"; shareId: string };

/** An invite link the pod gave ONCE: kept while the page is open, per address. */
interface HeldLink {
  documentId: string;
  email: string;
  url: string;
  copied: boolean;
  /** Its email went: the link is only there in case, and nobody is asked to copy it. */
  emailed: boolean;
}

export interface PagePeople {
  read: PeopleRead;
  email: string;
  /** The end date typed (`YYYY-MM-DD`), or empty. */
  until: string;
  /** "No end date" was chosen, over the one the person has. */
  noEnd: boolean;
  invalid: "email" | "until" | "untilUnfinished" | null;
  pending: Pending | null;
  failure: PeopleFailure | null;
  /** What the last invitation or new version came to, in words. */
  outcome: { kind: PageInvite["kind"]; email: string; words: string } | null;
  /** The links still here to copy, for this page. */
  links: readonly HeldLink[];
  /** The clipboard refused the last link: it is shown to be copied by hand. */
  copyFailed: boolean;
  /** The person whose Stop is being confirmed. */
  stopping: string | null;
  /** Somebody was just stopped: what that does not undo is said. */
  stopped: boolean;
  onOpen: () => void;
  onRetry: () => void;
  onEmail: (value: string) => void;
  onUntil: (value: string) => void;
  onNoEnd: (value: boolean) => void;
  /** `unfinished`: a date is half typed, which the field reports as empty. */
  onInvite: (input: { unfinished: boolean }) => void;
  onSend: (person: PagePerson) => void;
  onAskStop: (shareId: string | null) => void;
  onStop: (person: PagePerson) => void;
  onCopyResult: (email: string, ok: boolean) => void;
  /** Bring a person's held link back, and copy it. */
  onCopyLink: (email: string) => void;
}

const onDay = (date: Date | string) =>
  formatAbsoluteDate(new Date(date), Date.now(), {
    locale: ambientCatalogLocale(),
  });

/** The section's reads and acts for a web page; asks nothing when `enabled` is false. */
export function usePagePeople(
  documentId: string,
  say: (words: string) => void,
  {
    enabled,
    sending = null,
  }: {
    enabled: boolean;
    /** Holds what is sent to what was shown. */
    sending?: PageSending | null;
  }
): PagePeople {
  const t = exportT();
  const [opened, setOpened] = useState(false);
  const [email, setEmail] = useState("");
  const [until, setUntil] = useState("");
  const [noEnd, setNoEnd] = useState(false);
  const [invalid, setInvalid] = useState<PagePeople["invalid"]>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [failure, setFailure] = useState<PeopleFailure | null>(null);
  const [stopping, setStopping] = useState<string | null>(null);
  const [stopped, setStopped] = useState(false);
  const [outcome, setOutcome] = useState<PagePeople["outcome"]>(null);
  const [links, setLinks] = useState<HeldLink[]>([]);
  const [copyFailed, setCopyFailed] = useState(false);

  const settle = () => {
    setInvalid(null);
    setFailure(null);
    setStopping(null);
    setStopped(false);
  };
  const clearForm = () => {
    setEmail("");
    setUntil("");
    setNoEnd(false);
  };
  // Another page is on screen: what was typed and said was about the last one.
  // The links stay, each with its own page.
  const [page, setPage] = useState(documentId);
  if (page !== documentId) {
    setPage(documentId);
    clearForm();
    settle();
    setOutcome(null);
    setCopyFailed(false);
  }
  const onScreen = useRef(documentId);
  onScreen.current = documentId;

  const asked = enabled && opened;
  const list = trpc.shares.listPageShares.useQuery(
    { documentId },
    { enabled: asked, retry: false }
  );
  const share = trpc.shares.sharePage.useMutation();
  const update = trpc.shares.updatePage.useMutation();
  const unshare = trpc.shares.unsharePage.useMutation();

  /**
   * One act at a time (a ref: two presses in one frame are one act); its
   * failure kept as a line, the list read again. What it changes on screen
   * (`act`'s result, `failed`) only while its page is still the one shown.
   */
  const busy = useRef(false);
  const run = async (
    what: Pending,
    act: () => Promise<{ words: string; show: () => void }>
  ) => {
    if (busy.current) return;
    busy.current = true;
    const here = () => onScreen.current === documentId;
    setPending(what);
    setFailure(null);
    setStopped(false);
    try {
      const { words, show } = await act();
      if (here()) show();
      say(words);
    } catch (error) {
      if (error instanceof PageChanged || isShownChanged(error))
        await sending?.readAgain();
      const why =
        error instanceof NothingAsked
          ? error.why
          : error instanceof PageChanged
            ? "pageChanged"
            : error instanceof PageNotSaved
              ? "notSaved"
              : error instanceof PageNotRead
                ? "notRead"
                : peopleFailureOf(error);
      if (here()) setFailure(why);
      say(t(FAILED_WORDS[why]));
    }
    // A failed re-read shows as the list's own failure.
    await list.refetch();
    busy.current = false;
    setPending(null);
  };

  /** The page as the pod has it now: its newest version, the one just made. */
  const readNow = async () => {
    const held = (await sending?.hold("person")) ?? null;
    // A failed re-read keeps the last answer beside its error: never sent from.
    const { data, error } = await list.refetch();
    if (error) throw new NothingAsked("notRead");
    const versionId = held?.versionId ?? data?.latestVersion?.id;
    if (!data || !versionId) throw new NothingAsked("noVersion");
    return {
      sent: {
        versionId,
        ...(held ? { pageFingerprint: held.pageFingerprint } : {}),
      },
      people: data.people,
    };
  };

  /** What sharing came to: its words, and its link kept for that address. */
  const cameTo = (
    invite: PageInvite,
    sent: boolean
  ): { words: string; show: () => void } => {
    const words = outcomeWords(invite, sent);
    if (
      (invite.kind === "copyLink" || invite.kind === "emailed") &&
      invite.token
    ) {
      const url = new URL(
        inviteLinkPath(invite.token),
        window.location.origin
      ).toString();
      // A new link for an address kills the one before it, and only that one.
      setLinks((all) => [
        ...all.filter(
          (l) => l.documentId !== documentId || l.email !== invite.email
        ),
        {
          documentId,
          email: invite.email,
          url,
          copied: false,
          emailed: invite.kind === "emailed",
        },
      ]);
    }
    return {
      words,
      show: () => {
        setOutcome({ kind: invite.kind, email: invite.email, words });
        setCopyFailed(false);
      },
    };
  };

  const onCopyResult = (address: string, ok: boolean) => {
    setCopyFailed(!ok);
    if (ok) {
      setLinks((all) =>
        all.map((l) =>
          l.documentId === documentId && l.email === address
            ? { ...l, copied: true }
            : l
        )
      );
    }
    say(t(ok ? "share.person.copyLink.copied" : "share.page.link.copyFailed"));
  };

  return {
    read: peopleReadOf({ asked, data: list.data, error: list.error }),
    email,
    until,
    noEnd,
    invalid,
    pending,
    failure,
    outcome,
    links: links.filter((l) => l.documentId === documentId),
    copyFailed,
    stopping,
    stopped,
    onOpen: () => {
      settle();
      // Asked once already: read again, since others share it too.
      if (asked) void list.refetch();
      setOpened(true);
    },
    onRetry: () => void list.refetch(),
    onEmail: (value) => {
      setEmail(value);
      setInvalid(null);
      setNoEnd(false);
      setStopping(null);
    },
    onUntil: (value) => {
      setUntil(value);
      setInvalid(null);
    },
    onNoEnd: setNoEnd,
    onInvite: ({ unfinished }) => {
      const address = email.trim();
      if (!validEmail(address)) {
        setInvalid("email");
        return;
      }
      if (unfinished) {
        setInvalid("untilUnfinished");
        return;
      }
      const end = endDateOf(until, Date.now());
      if (!end.ok) {
        setInvalid("until");
        return;
      }
      void run({ act: "invite" }, async () => {
        const { sent, people } = await readNow();
        const result = await share.mutateAsync({
          documentId,
          ...sent,
          email: address,
          expiresAt: endDateToSend({
            typed: end.at,
            held: heldEndOf(address, people, Date.now()),
            noEnd,
          }),
        });
        const { words, show } = cameTo(pageInviteOf(result, address), false);
        return {
          words,
          show: () => {
            show();
            clearForm();
          },
        };
      });
    },
    onSend: (person) =>
      void run({ act: "send", shareId: person.shareId }, async () => {
        const { sent } = await readNow();
        const result = await update.mutateAsync({
          shareId: person.shareId,
          ...sent,
        });
        // Somebody whose invitation ran out gets a new one, with its link.
        return cameTo(pageInviteOf(result, person.email), true);
      }),
    onAskStop: (shareId) => {
      setStopping(shareId);
      setStopped(false);
    },
    onStop: ({ shareId, email: stoppedEmail }) =>
      void run({ act: "stop", shareId }, async () => {
        await unshare.mutateAsync({ shareId });
        // Their link is dead with it: never left there to copy. Somebody
        // else's stays.
        setLinks((all) =>
          all.filter(
            (l) => l.documentId !== documentId || l.email !== stoppedEmail
          )
        );
        return {
          words: t("share.page.stopped"),
          show: () => {
            setStopping(null);
            setOutcome((o) => (o?.email === stoppedEmail ? null : o));
            setStopped(true);
          },
        };
      }),
    onCopyResult,
    onCopyLink: (address) => {
      const link = links.find(
        (l) => l.documentId === documentId && l.email === address
      );
      if (!link) return;
      setOutcome({
        kind: "copyLink",
        email: address,
        words: t("share.page.link.again", { email: address }),
      });
      setStopped(false);
      void copyText(link.url).then((ok) => onCopyResult(address, ok));
    },
  };
}

const copyText = async (text: string) => {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
};

/** The pod was asked for nothing: the page was not read, or has no version. */
class NothingAsked extends Error {
  constructor(readonly why: "notRead" | "noVersion") {
    super(why);
  }
}

const FAILED_WORDS = {
  notRead: "share.page.failed.notRead",
  pageChanged: "share.page.failed.pageChanged",
  notSaved: "share.page.failed.notSaved",
  noVersion: "share.page.failed.noVersion",
  changed: "share.page.failed.changed",
  policy: "share.person.refused.policy",
  notAllowed: "share.page.notAllowed",
  version: "share.page.failed.version",
  ended: "share.page.failed.ended",
  email: "share.person.invalid",
  until: "share.page.until.past",
  unsure: "share.page.failed.unsure",
} as const satisfies Record<PeopleFailure, ExportCopyKey>;

const INVITE_WORDS = {
  emailed: "share.page.emailed",
  copyLink: "share.page.copyLink",
  alreadyInvited: "share.page.alreadyInvited",
  joined: "share.page.joined",
  proposed: "share.person.proposed",
} as const satisfies Record<PageInvite["kind"], ExportCopyKey>;

/** A new version sent: only who joined can open it already. */
const SENT_WORDS = {
  ...INVITE_WORDS,
  copyLink: "share.page.sentVersion.copyLink",
  alreadyInvited: "share.page.sentVersion.invited",
  joined: "share.page.sentVersion",
} as const satisfies Record<PageInvite["kind"], ExportCopyKey>;

function outcomeWords(invite: PageInvite, sent: boolean): string {
  const t = exportT();
  const words = t((sent ? SENT_WORDS : INVITE_WORDS)[invite.kind], {
    email: invite.email,
    mail:
      invite.kind === "copyLink" ? t(`share.page.mail.${invite.issue}`) : "",
  });
  return invite.kind === "copyLink" && invite.until
    ? `${words} ${t("share.page.copyLink.until", { date: onDay(invite.until) })}`
    : words;
}

const STATUS_WORDS = {
  joined: "share.page.status.joined",
  invited: "share.person.list.invited",
  invite_expired: "share.page.status.inviteExpired",
  expired: "share.page.status.expired",
  blocked: "share.page.status.blocked",
} as const satisfies Record<PersonStanding, ExportCopyKey>;

const INVALID_DATE_WORDS = {
  until: "share.page.until.past",
  untilUnfinished: "share.page.until.unfinished",
} as const;

const LINE = "type-meta leading-relaxed text-foreground/65";

export function PagePeopleSection({
  people,
  sending = null,
  made = true,
  maySend = true,
}: {
  people: PagePeople;
  sending?: PageSending | null;
  /** Made from a document, which its person never sees. */
  made?: boolean;
  /** False: who has it, and Stop, but nothing new goes (`ShareSections`). */
  maySend?: boolean;
}) {
  const t = exportT();
  const headingId = useId();
  const { read, stopping, stopped } = people;
  // A press on Stop or Keep sharing removes the button that had the focus: it
  // goes to what was said, or back to the person's own menu.
  const section = useRef<HTMLElement>(null);
  const asked = useRef<string | null>(null);
  useEffect(() => {
    const was = asked.current;
    asked.current = stopping;
    if (!was || stopping) return;
    if (document.activeElement && document.activeElement !== document.body)
      return;
    section.current
      ?.querySelector<HTMLElement>(
        stopped ? "[data-page-stopped]" : `[data-person-more="${was}"]`
      )
      ?.focus();
  }, [stopping, stopped]);
  return (
    <section
      ref={section}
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
      {read.state === "read" &&
        (read.data.allowed ? (
          maySend && (
            <InviteForm
              people={people}
              listed={read.data.people}
              explain={t(
                made ? "share.page.explain" : "share.page.explain.own"
              )}
              version={
                sending && <SentVersion sending={sending} door="person" />
              }
            />
          )
        ) : (
          <p className={LINE}>{t("share.person.refused.policy")}</p>
        ))}
      {/* What an act came to stays, whatever the list then says: a link is
          given once, and a failed re-read must not take it away. */}
      {people.failure && (
        <p className="type-meta leading-relaxed text-danger" role="alert">
          {t(FAILED_WORDS[people.failure])}
        </p>
      )}
      {people.pending?.act === "invite" && !sending?.saving && (
        <p className={LINE} role="status">
          {t("share.sends.inviting")}
        </p>
      )}
      <Outcome people={people} />
      {stopped && (
        <p className={LINE} data-page-stopped="" tabIndex={-1}>
          {t("share.page.stopped")}
        </p>
      )}
      {read.state === "read" && (
        <PeopleRows
          people={people}
          listing={read.data}
          maySend={maySend}
          changed={
            sending?.read.state === "read" &&
            personVersion(sending.read.data)?.kind === "now"
          }
        />
      )}
    </section>
  );
}

function InviteForm({
  people,
  listed,
  explain,
  version,
}: {
  people: PagePeople;
  listed: readonly PagePerson[];
  explain: string;
  /** Which version Invite sends. */
  version: ReactNode;
}) {
  const t = exportT();
  const held = heldEndOf(people.email, listed, Date.now());
  const badDate =
    people.invalid === "until" || people.invalid === "untilUnfinished"
      ? people.invalid
      : null;
  return (
    <>
      <p className={LINE}>{explain}</p>
      {version}
      <form
        className="flex w-full flex-col items-start gap-2"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          const date =
            event.currentTarget.querySelector<HTMLInputElement>(
              'input[type="date"]'
            );
          people.onInvite({ unfinished: date?.validity.badInput ?? false });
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
              isInvalid={badDate !== null}
              description={
                people.until !== ""
                  ? undefined
                  : held && !people.noEnd
                    ? t("share.page.until.held", { date: onDay(held) })
                    : t("share.page.until.none")
              }
              errorMessage={
                badDate ? t(INVALID_DATE_WORDS[badDate]) : undefined
              }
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
            {/* The one filled act now: Copy link steps down (`ShareSections`). */}
            <Button
              type="submit"
              size="sm"
              color="primary"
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

/**
 * What the last act came to, with the person's link while it is here. Aside
 * while somebody else is being invited or stopped: one thing at a time, and
 * the link stays in that person's ⋯.
 */
function Outcome({ people }: { people: PagePeople }) {
  const t = exportT();
  const { outcome } = people;
  if (!outcome || people.stopping || people.email.trim() !== "") return null;
  // Emailed: the link waits in that person's ⋯.
  const link =
    outcome.kind === "emailed"
      ? undefined
      : people.links.find((l) => l.email === outcome.email);
  return (
    <div
      className="flex w-full flex-col items-start gap-2"
      data-page-invite={outcome.kind}
    >
      <p className={LINE}>{outcome.words}</p>
      {link && !people.copyFailed && (
        <CopyButton
          text={link.url}
          label={t("share.person.copyLink.copy")}
          copiedLabel={t("share.person.copyLink.copied")}
          variant="flat"
          onResult={(ok) => people.onCopyResult(link.email, ok)}
        />
      )}
      {link && people.copyFailed && (
        <>
          <p className="type-meta leading-relaxed text-danger" role="alert">
            {t("share.page.link.copyFailed")}
          </p>
          <Input
            size="sm"
            isReadOnly
            aria-label={t("share.page.link.field", { email: link.email })}
            value={link.url}
            onFocus={(event) => (event.target as HTMLInputElement).select()}
          />
        </>
      )}
    </div>
  );
}

function PeopleRows({
  people,
  listing,
  maySend,
  changed,
}: {
  people: PagePeople;
  maySend: boolean;
  listing: Extract<PeopleRead, { state: "read" }>["data"];
  /** The page has changes no version holds yet: everybody has an older one. */
  changed: boolean;
}) {
  const t = exportT();
  const [all, setAll] = useState(false);
  const rows = listing.people;
  if (rows.length === 0) {
    return <p className={LINE}>{t("share.person.list.none")}</p>;
  }
  // Inviting: only what this address already has; the rest is back after.
  const inviting = listing.allowed && people.email.trim() !== "";
  const same = inviting ? personAt(people.email, rows) : null;
  const shown = inviting
    ? same
      ? [same]
      : []
    : all
      ? rows
      : rows.slice(0, PEOPLE_SHOWN);
  return (
    <>
      {shown.length > 0 && (
        <ul className="flex w-full flex-col gap-1">
          {shown.map((p) => (
            <li key={p.shareId} data-page-person={p.status}>
              {people.stopping === p.shareId ? (
                <ConfirmStop person={p} people={people} />
              ) : (
                <PersonLine
                  person={p}
                  people={people}
                  allowed={listing.allowed}
                  maySend={maySend}
                  changed={changed}
                />
              )}
            </li>
          ))}
        </ul>
      )}
      {!inviting && rows.length > shown.length && (
        <Button size="sm" variant="light" onPress={() => setAll(true)}>
          {t("share.page.showAll", { n: rows.length })}
        </Button>
      )}
      {!inviting && all && listing.truncated && (
        <p className={LINE}>{t("share.page.truncated", { n: rows.length })}</p>
      )}
    </>
  );
}

function PersonLine({
  person,
  people,
  allowed,
  maySend,
  changed,
}: {
  person: PagePerson;
  maySend: boolean;
  people: PagePeople;
  allowed: boolean;
  changed: boolean;
}) {
  const t = exportT();
  const name = person.name ?? person.email;
  const standing = standingOf(person, allowed);
  const behind =
    (person.behind || changed) && allowed && standing !== "expired";
  const link =
    standing === "invited"
      ? people.links.find((l) => l.email === person.email)
      : undefined;
  const facts = [
    t(STATUS_WORDS[standing]),
    ...(person.expiresAt && standing !== "expired"
      ? [t("share.page.status.until", { date: onDay(person.expiresAt) })]
      : []),
    ...(behind ? [t("share.page.status.behind")] : []),
    ...(link && !link.copied && !link.emailed
      ? [t("share.page.status.linkNotCopied")]
      : []),
  ];
  return (
    <div className="type-meta flex items-center gap-2">
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-foreground" title={person.email}>
          {name}
        </span>
        <span className="text-foreground/65">{facts.join(" · ")}</span>
      </span>
      <Dropdown placement="bottom-end">
        <DropdownTrigger>
          <Button
            isIconOnly
            size="sm"
            variant="light"
            radius="md"
            aria-label={t("share.page.more", { name })}
            data-person-more={person.shareId}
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
            ...(behind && maySend
              ? [
                  <DropdownItem
                    key="send"
                    onPress={() => people.onSend(person)}
                  >
                    {t("share.page.sendVersion")}
                  </DropdownItem>,
                ]
              : []),
            ...(link
              ? [
                  <DropdownItem
                    key="link"
                    onPress={() => people.onCopyLink(person.email)}
                  >
                    {t("share.page.link.copyTheirs")}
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
