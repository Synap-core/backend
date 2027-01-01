"use client";

/**
 * Share › a web page › people, as state: invite ONE person by email to read
 * ONE version of the page, see who it is shared with, send them the new
 * version, and stop. Drawn by `people-steps.tsx` and Share's home; its pure
 * half is `page-people-model.ts`; the doors are the pod's (`shares.sharePage`,
 * `updatePage`, `unsharePage`, `listPageShares`).
 *
 * What it says plainly, because the person would otherwise assume the reverse:
 *   - whether the invitation was emailed, as the pod answered it. When it
 *     can't say so (it has no way to send, nobody answered, it did not go) the
 *     invite link is here, ONCE, to send by hand;
 *   - emailed or not, the link is kept per address while the page is open, on
 *     that person's own step (an email can land in spam);
 *   - only who joined can open it: an invited person is said to be invited;
 *   - a page made again changes nothing for them until it is sent.
 *
 * An end date is optional; the pod checks it each time the page is opened.
 *
 * ONE state per page, held OUTSIDE the popover (`usePagePeople`, from
 * `WithShare`), like the public link: the once-shown link outlives a panel
 * that closes.
 */

import { useRef, useState } from "react";
import { ambientCatalogLocale } from "@synap-core/types/i18n";
import { formatAbsoluteDate } from "@synap-core/types/value-format";
import { trpc } from "../../../../lib/trpc";
import { exportT, type ExportCopyKey } from "../export/copy";
import {
  endDateOf,
  endDateToSend,
  heldEndOf,
  pageInviteOf,
  peopleFailureOf,
  peopleReadOf,
  type PageInvite,
  type PagePerson,
  type PeopleFailure,
  type PeopleRead,
} from "./page-people-model";
import {
  PageChanged,
  PageNotRead,
  PageNotSaved,
  type PageSending,
} from "./page-sending";
import { isShownChanged } from "./page-sending-model";
import { inviteLinkPath, validEmail } from "./person-share-model";

type Pending = { act: "invite" } | { act: "send" | "stop"; shareId: string };

/** An invite link the pod gave ONCE: kept while the page is open, per address. */
interface HeldLink {
  documentId: string;
  email: string;
  url: string;
}

/** What an invitation came to; `shareId`: whose it is, null while it is reviewed. */
export interface Invited {
  kind: PageInvite["kind"];
  shareId: string | null;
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
  onOpen: () => void;
  onRetry: () => void;
  /** Another step is on screen: what failed or came of this one is done with. */
  onLeave: () => void;
  onEmail: (value: string) => void;
  onUntil: (value: string) => void;
  onNoEnd: (value: boolean) => void;
  /** `unfinished`: a date is half typed, which the field reports as empty. */
  onInvite: (input: { unfinished: boolean }) => Promise<Invited | null>;
  /** Whether it was sent. */
  onSend: (person: PagePerson) => Promise<boolean>;
  /** Whether it was stopped. */
  onStop: (person: PagePerson) => Promise<boolean>;
  onCopyResult: (ok: boolean) => void;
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
  const [outcome, setOutcome] = useState<PagePeople["outcome"]>(null);
  const [links, setLinks] = useState<HeldLink[]>([]);

  const settle = () => {
    setInvalid(null);
    setFailure(null);
    setOutcome(null);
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
  }
  const onScreen = useRef(documentId);
  onScreen.current = documentId;

  const asked = enabled && opened;
  const list = trpc.shares.listPageShares.useQuery(
    { documentId },
    { enabled: asked, retry: false }
  );
  const utils = trpc.useUtils();
  const share = trpc.shares.sharePage.useMutation();
  const update = trpc.shares.updatePage.useMutation();
  const unshare = trpc.shares.unsharePage.useMutation();

  /**
   * One act at a time (a ref: two presses in one frame are one act); its
   * failure kept as a line, the list read again. What it changes on screen
   * (`act`'s result, `failed`) only while its page is still the one shown.
   */
  const busy = useRef(false);
  const run = async <T>(
    what: Pending,
    act: () => Promise<{ words: string; show: () => void; came: T }>
  ): Promise<T | null> => {
    if (busy.current) return null;
    busy.current = true;
    const here = () => onScreen.current === documentId;
    setPending(what);
    setFailure(null);
    let came: T | null = null;
    try {
      const out = await act();
      came = out.came;
      if (here()) out.show();
      say(out.words);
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
    // A failed re-read shows as the list's own failure, and as no mark on
    // Share's button.
    await Promise.all([
      list.refetch(),
      utils.shares.sharedNow.invalidate({ documentId }).catch(() => undefined),
    ]);
    busy.current = false;
    setPending(null);
    return came;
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
        },
      ]);
    }
    return {
      words,
      show: () => {
        setOutcome({ kind: invite.kind, email: invite.email, words });
      },
    };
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
    onOpen: () => {
      settle();
      // Asked once already: read again, since others share it too.
      if (asked) void list.refetch();
      setOpened(true);
    },
    onRetry: () => void list.refetch(),
    onLeave: settle,
    onEmail: (value) => {
      setEmail(value);
      setInvalid(null);
      setNoEnd(false);
    },
    onUntil: (value) => {
      setUntil(value);
      setInvalid(null);
    },
    onNoEnd: setNoEnd,
    onInvite: async ({ unfinished }) => {
      const address = email.trim();
      if (!validEmail(address)) {
        setInvalid("email");
        return null;
      }
      if (unfinished) {
        setInvalid("untilUnfinished");
        return null;
      }
      const end = endDateOf(until, Date.now());
      if (!end.ok) {
        setInvalid("until");
        return null;
      }
      return run<Invited>({ act: "invite" }, async () => {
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
        const invite = pageInviteOf(result, address);
        const { words, show } = cameTo(invite, false);
        return {
          words,
          came: {
            kind: invite.kind,
            shareId: result.status === "proposed" ? null : result.shareId,
          },
          show: () => {
            show();
            clearForm();
          },
        };
      });
    },
    onSend: async (person) =>
      (await run({ act: "send", shareId: person.shareId }, async () => {
        const { sent } = await readNow();
        const result = await update.mutateAsync({
          shareId: person.shareId,
          ...sent,
        });
        // Somebody whose invitation ran out gets a new one, with its link.
        return {
          ...cameTo(pageInviteOf(result, person.email), true),
          came: true,
        };
      })) === true,
    onStop: async ({ shareId, email: stoppedEmail }) =>
      (await run({ act: "stop", shareId }, async () => {
        await unshare.mutateAsync({ shareId });
        // Their link is dead with it. Somebody else's stays.
        setLinks((all) =>
          all.filter(
            (l) => l.documentId !== documentId || l.email !== stoppedEmail
          )
        );
        return {
          words: t("share.page.stopped"),
          show: () => setOutcome(null),
          came: true,
        };
      })) === true,
    onCopyResult: (ok) =>
      say(
        t(ok ? "share.person.copyLink.copied" : "share.page.link.copyFailed")
      ),
  };
}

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

/** Why an act did not land, in words. */
export const peopleFailedWords = (failure: PeopleFailure): string =>
  exportT()(FAILED_WORDS[failure]);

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
