"use client";

/**
 * Share › people, for a VIEW, as state (founder, 29 Dec 2026): one email
 * field. Somebody on this pod sees the view live; anybody else gets a copy as
 * it is now. The person never picks which: once an address is typed the pod is
 * asked (`shares.viewPerson`) and what will happen is said before the button
 * that does it. Drawn by `view-people-steps.tsx` and Share's list; the pure
 * half is `person-share-model.ts`.
 *
 * The acts: send a copy (`shares.shareViewCopy`, with the columns that were
 * just named; what it came to says the rows it really holds), add somebody to
 * the view's space (`workspaces.addMember`, only when the pod says this person
 * may), stop (`shares.unsharePage`). Live needs no act: they already open it,
 * and are sent the link.
 *
 * ONE state per page, held OUTSIDE the popover (`WithShare`), so an invite
 * link given once is still there when it reopens.
 */

import { useEffect, useRef, useState } from "react";
import { trpc } from "../../../../lib/trpc";
import { exportT, type ExportCopyKey } from "../export/copy";
import { pageInviteOf, type PageInvite } from "./page-people-model";
import {
  copiesReadOf,
  copyOf,
  inviteLinkPath,
  standingReadOf,
  validEmail,
  viewShareFailureOf,
  type CopiesRead,
  type StandingRead,
  type ViewCopyHolder,
  type ViewShareFailure,
} from "./person-share-model";
import type { Invited } from "./use-page-people";

/** What Share can share with a person here. A view, today. */
export interface PersonSubject {
  resourceType: "view";
  resourceId: string;
}

type Pending = "send" | "add" | "stop";

/** An invite link the pod gave ONCE: kept while the page is open, per address. */
interface HeldLink {
  viewId: string;
  email: string;
  url: string;
}

export interface PersonShare {
  copies: CopiesRead;
  email: string;
  invalid: boolean;
  standing: StandingRead;
  pending: Pending | null;
  failure: ViewShareFailure | null;
  /** What the last act came to; `kind`: the invitation's, when it was one. */
  outcome: {
    kind: PageInvite["kind"] | null;
    email: string;
    words: string;
  } | null;
  /** The invite links still here to copy, for this view. */
  links: readonly HeldLink[];
  onOpen: () => void;
  onRetry: () => void;
  /** Another step is on screen: what failed or came of this one is done with. */
  onLeave: () => void;
  onEmail: (value: string) => void;
  /** Send the copy on offer; null when nothing went. */
  onSubmit: () => Promise<Invited | null>;
  /** Add them to the view's space, when the pod says this person may. */
  onAdd: () => void;
  /** Whether it was stopped. */
  onStop: (holder: ViewCopyHolder) => Promise<boolean>;
  onCopyResult: (ok: boolean) => void;
}

/** Typing stops this long before the pod is asked about an address. */
export const ASK_AFTER_MS = 400;

const FAILED_WORDS = {
  changed: "share.view.failed.changed",
  notAllowed: "share.view.notAllowed",
  often: "share.view.failed.often",
  unsure: "share.view.failed.unsure",
} as const satisfies Record<ViewShareFailure, ExportCopyKey>;

const SENT_WORDS = {
  emailed: "share.page.emailed",
  copyLink: "share.page.copyLink",
  alreadyInvited: "share.view.alreadyInvited",
  joined: "share.view.joined",
  proposed: "share.person.proposed",
} as const satisfies Record<PageInvite["kind"], ExportCopyKey>;

/** Why an act did not land, in words. */
export const viewFailedWords = (failure: ViewShareFailure): string =>
  exportT()(FAILED_WORDS[failure]);

/** The reads and acts for `subject`. Hold ONCE per page. */
export function usePersonShare(
  subject: PersonSubject,
  say: (words: string) => void
): PersonShare {
  const t = exportT();
  const viewId = subject.resourceId;
  const [opened, setOpened] = useState(false);
  const [email, setEmail] = useState("");
  const [asked, setAsked] = useState("");
  const [invalid, setInvalid] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [failure, setFailure] = useState<ViewShareFailure | null>(null);
  const [outcome, setOutcome] = useState<PersonShare["outcome"]>(null);
  const [links, setLinks] = useState<HeldLink[]>([]);

  // Another view is on screen: what was typed and said was about the last one.
  // The links stay, each with its own view.
  const [view, setView] = useState(viewId);
  if (view !== viewId) {
    setView(viewId);
    setEmail("");
    setAsked("");
    setInvalid(false);
    setFailure(null);
    setOutcome(null);
  }
  const onScreen = useRef(viewId);
  onScreen.current = viewId;

  const address = validEmail(email) ? email.trim().toLowerCase() : "";
  useEffect(() => {
    if (address === asked) return;
    const timer = setTimeout(() => setAsked(address), ASK_AFTER_MS);
    return () => clearTimeout(timer);
  }, [address, asked]);

  const list = trpc.shares.listViewCopies.useQuery(
    { viewId },
    { enabled: opened, retry: false }
  );
  // Never from memory: what is said here is what the next press does.
  const person = trpc.shares.viewPerson.useQuery(
    { viewId, email: asked },
    {
      enabled: opened && asked !== "",
      retry: false,
      gcTime: 0,
      refetchOnWindowFocus: false,
    }
  );
  const share = trpc.shares.shareViewCopy.useMutation();
  const add = trpc.workspaces.addMember.useMutation();
  const unshare = trpc.shares.unsharePage.useMutation();

  const standing = standingReadOf({
    typed: email,
    asked,
    data: person.isFetching ? undefined : person.data,
    error: person.isFetching ? null : person.error,
  });
  const now = standing.state === "read" ? standing.standing : null;

  /** One act at a time; its failure kept as a line, what it changed read again. */
  const busy = useRef(false);
  const run = async <T>(
    what: Pending,
    act: () => Promise<{ words: string; show: () => void; came: T }>
  ): Promise<T | null> => {
    if (busy.current) return null;
    busy.current = true;
    const here = () => onScreen.current === viewId;
    setPending(what);
    setFailure(null);
    setOutcome(null);
    let came: T | null = null;
    try {
      const out = await act();
      came = out.came;
      if (here()) out.show();
      say(out.words);
    } catch (error) {
      const why = viewShareFailureOf(error);
      if (here()) setFailure(why);
      say(t(FAILED_WORDS[why]));
      if (here() && what !== "stop") void person.refetch();
    }
    await list.refetch();
    busy.current = false;
    setPending(null);
    return came;
  };

  const sendCopy = (columns: string[]) =>
    run<Invited>("send", async () => {
      const result = await share.mutateAsync({ viewId, email: asked, columns });
      const invite = pageInviteOf(result, asked);
      const came = t(SENT_WORDS[invite.kind], {
        email: invite.email,
        mail:
          invite.kind === "copyLink"
            ? t(`share.page.mail.${invite.issue}`)
            : "",
      });
      // The rows as they went, which may not be the ones counted before.
      const words =
        result.status === "proposed"
          ? came
          : `${came} ${t(
              result.copy.more
                ? "share.view.sent.rows.more"
                : "share.view.sent.rows",
              { rows: result.copy.rows }
            )}`;
      const token = "token" in invite ? invite.token : null;
      if (token) {
        const url = new URL(
          inviteLinkPath(token),
          window.location.origin
        ).toString();
        // A new link for an address kills the one before it, and only that one.
        setLinks((all) => [
          ...all.filter((l) => l.viewId !== viewId || l.email !== invite.email),
          { viewId, email: invite.email, url },
        ]);
      }
      return {
        words,
        came: {
          kind: invite.kind,
          shareId: result.status === "proposed" ? null : result.shareId,
        },
        show: () => {
          setEmail("");
          setOutcome({ kind: invite.kind, email: invite.email, words });
        },
      };
    });

  const addToSpace = (
    blocked: Extract<NonNullable<typeof now>, { mode: "live_blocked" }>,
    userId: string
  ) =>
    void run("add", async () => {
      const result = await add.mutateAsync({
        workspaceId: blocked.space.id,
        userId,
        role: "viewer",
      });
      const words = t(
        result.status === "proposed"
          ? "share.view.added.proposed"
          : "share.view.added",
        { email: asked, space: blocked.space.name }
      );
      return {
        words,
        came: true,
        show: () => {
          setOutcome({ kind: null, email: asked, words });
          // What they see now replaces the offer to add them.
          void person.refetch();
        },
      };
    });

  return {
    copies: copiesReadOf({ data: list.data, error: list.error }),
    email,
    invalid,
    standing,
    pending,
    failure,
    outcome,
    links: links.filter((l) => l.viewId === viewId),
    onOpen: () => {
      setFailure(null);
      setOutcome(null);
      setLinks([]);
      if (opened) void list.refetch();
      if (opened && asked) void person.refetch();
      setOpened(true);
    },
    onRetry: () => {
      if (list.error) void list.refetch();
      if (person.error) void person.refetch();
    },
    onLeave: () => {
      setInvalid(false);
      setFailure(null);
      setOutcome(null);
    },
    onEmail: (value) => {
      setEmail(value);
      setInvalid(false);
      setFailure(null);
      setOutcome(null);
    },
    onSubmit: async () => {
      if (!address) {
        setInvalid(true);
        return null;
      }
      // Enter before the pod answered does nothing: it was not said yet.
      const copy = now && copyOf(now);
      return copy ? sendCopy(copy.columns.map((c) => c.key)) : null;
    },
    onAdd: () => {
      if (now?.mode === "live_blocked" && now.add) {
        addToSpace(now, now.add.userId);
      }
    },
    onStop: async ({ shareId, email: stopped }) =>
      (await run("stop", async () => {
        await unshare.mutateAsync({ shareId });
        // Their link is dead with it. Somebody else's stays.
        setLinks((all) =>
          all.filter((l) => l.viewId !== viewId || l.email !== stopped)
        );
        return {
          words: t("share.page.stopped"),
          came: true,
          show: () => setOutcome(null),
        };
      })) === true,
    onCopyResult: (ok) =>
      say(
        t(ok ? "share.person.copyLink.copied" : "share.page.link.copyFailed")
      ),
  };
}
