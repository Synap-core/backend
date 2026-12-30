"use client";

/**
 * Share › Person, for a VIEW (founder, 29 Dec 2026): one email field. Somebody
 * on this pod sees the view live; anybody else gets a copy as it is now. The
 * person never picks which: once an address is typed the pod is asked
 * (`shares.viewPerson`) and what will happen is said before the button that
 * does it. The pure half is `person-share-model.ts`.
 *
 * The acts: send a copy (`shares.shareViewCopy`, with the columns that were
 * just named; what it came to says the rows it really holds), add somebody to
 * the view's space (`workspaces.addMember`, only when the pod says this person
 * may), stop (`shares.unsharePage`). Live needs no act: they already open it,
 * and are sent the link.
 *
 * Adding somebody opens the WHOLE space to them, so it is never what Enter
 * does, and a copy stands beside it as the smaller choice, filled.
 *
 * ONE state per page, held OUTSIDE the popover (`usePersonShare`, from
 * `WithShare`), so an invite link given once is still there when it reopens.
 */

import { useEffect, useId, useRef, useState } from "react";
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
  pageInviteOf,
  type PageInvite,
} from "./page-people-model";
import {
  copiesReadOf,
  copyOf,
  copyWords,
  inviteLinkPath,
  standingReadOf,
  standingWords,
  validEmail,
  viewShareFailureOf,
  type CopiesRead,
  type StandingRead,
  type ViewCopyHolder,
  type ViewShareFailure,
  type ViewStanding,
} from "./person-share-model";

/** What Share can share with a person here. A view, today. */
export interface PersonSubject {
  resourceType: "view";
  resourceId: string;
}

type Pending = "send" | "add" | "stop";

export interface PersonShare {
  copies: CopiesRead;
  email: string;
  invalid: boolean;
  standing: StandingRead;
  /** The section holds the popover's one filled button. */
  hasNextMove: boolean;
  pending: Pending | null;
  failure: ViewShareFailure | null;
  /** What the last act came to, and an invite link given once. */
  outcome: { words: string; link: string | null } | null;
  copyFailed: boolean;
  stopping: string | null;
  onOpen: () => void;
  onRetry: () => void;
  onEmail: (value: string) => void;
  /** Send the copy on offer. */
  onSubmit: () => void;
  /** Add them to the view's space, when the pod says this person may. */
  onAdd: () => void;
  onAskStop: (shareId: string | null) => void;
  onStop: (holder: ViewCopyHolder) => void;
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

const onDay = (date: Date | string) =>
  formatAbsoluteDate(new Date(date), Date.now(), {
    locale: ambientCatalogLocale(),
  });

/** The section's reads and acts, for `subject`. Hold ONCE per page. */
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
  const [copyFailed, setCopyFailed] = useState(false);
  const [stopping, setStopping] = useState<string | null>(null);

  // Another view is on screen: what was typed and said was about the last one.
  const [view, setView] = useState(viewId);
  if (view !== viewId) {
    setView(viewId);
    setEmail("");
    setAsked("");
    setInvalid(false);
    setFailure(null);
    setOutcome(null);
    setCopyFailed(false);
    setStopping(null);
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
  const run = async (
    what: Pending,
    act: () => Promise<{ words: string; show: () => void }>
  ) => {
    if (busy.current) return;
    busy.current = true;
    const here = () => onScreen.current === viewId;
    setPending(what);
    setFailure(null);
    setOutcome(null);
    setCopyFailed(false);
    try {
      const { words, show } = await act();
      if (here()) show();
      say(words);
    } catch (error) {
      const why = viewShareFailureOf(error);
      if (here()) setFailure(why);
      say(t(FAILED_WORDS[why]));
      if (here() && what !== "stop") void person.refetch();
    }
    await list.refetch();
    busy.current = false;
    setPending(null);
  };

  const sendCopy = (columns: string[]) =>
    void run("send", async () => {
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
              { rows: 12 }
            )}`;
      const token = "token" in invite ? invite.token : null;
      return {
        words,
        show: () => {
          setEmail("");
          setOutcome({
            words,
            link: token
              ? new URL(
                  inviteLinkPath(token),
                  window.location.origin
                ).toString()
              : null,
          });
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
        show: () => {
          setOutcome({ words, link: null });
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
    hasNextMove:
      !!now &&
      (!!copyOf(now) || (now.mode === "live_blocked" && now.add !== null)),
    pending,
    failure,
    outcome,
    copyFailed,
    stopping,
    onOpen: () => {
      setFailure(null);
      setStopping(null);
      if (opened) void list.refetch();
      if (opened && asked) void person.refetch();
      setOpened(true);
    },
    onRetry: () => {
      if (list.error) void list.refetch();
      if (person.error) void person.refetch();
    },
    onEmail: (value) => {
      setEmail(value);
      setInvalid(false);
      setFailure(null);
      setStopping(null);
    },
    onSubmit: () => {
      if (!address) {
        setInvalid(true);
        return;
      }
      // Enter before the pod answered does nothing: it was not said yet.
      const copy = now && copyOf(now);
      if (copy) sendCopy(copy.columns.map((c) => c.key));
      else if (now?.mode === "live_blocked" && now.add) addToSpace(now, now.add.userId);
    },
    onAdd: () => {
      if (now?.mode === "live_blocked" && now.add) {
        addToSpace(now, now.add.userId);
      }
    },
    onAskStop: (shareId) => {
      setStopping(shareId);
      setOutcome(null);
    },
    onStop: ({ shareId }) =>
      void run("stop", async () => {
        await unshare.mutateAsync({ shareId });
        const words = t("share.page.stopped");
        return {
          words,
          show: () => {
            setStopping(null);
            setOutcome({ words, link: null });
          },
        };
      }),
    onCopyResult: (ok) => {
      setCopyFailed(!ok);
      say(
        t(ok ? "share.person.copyLink.copied" : "share.page.link.copyFailed")
      );
    },
  };
}

const LINE = "type-meta leading-relaxed text-foreground/65";

export function PersonSection({ person }: { person: PersonShare }) {
  const t = exportT();
  const headingId = useId();
  const { copies } = person;
  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col items-start gap-2"
      data-person-section={copies.state}
    >
      <h2 id={headingId} className="type-caption font-medium text-foreground">
        {t("share.person.title")}
      </h2>
      {copies.state === "loading" && (
        <p className={LINE} role="status">
          {t("share.view.loading")}
        </p>
      )}
      {copies.state === "failed" && (
        <ResourceRowError
          compact
          message={t("share.view.listUnread")}
          onRetry={person.onRetry}
        />
      )}
      {copies.state === "refused" && (
        <p className={LINE}>{t("share.view.notAllowed")}</p>
      )}
      {copies.state === "read" && (
        <ShareForm person={person} holders={copies.data.people} />
      )}
      {person.failure && (
        <p className="type-meta leading-relaxed text-danger" role="alert">
          {t(FAILED_WORDS[person.failure])}
        </p>
      )}
      <Outcome person={person} />
      {copies.state === "read" &&
        person.email.trim() === "" &&
        copies.data.people.length > 0 && (
          <Holders
            person={person}
            holders={copies.data.people}
            truncated={copies.data.truncated}
          />
        )}
    </section>
  );
}

function ShareForm({
  person,
  holders,
}: {
  person: PersonShare;
  holders: readonly ViewCopyHolder[];
}) {
  const t = exportT();
  const { standing } = person;
  const email = person.email.trim();
  const has = holders.some((h) => h.email === email.toLowerCase());
  return (
    <>
      <p className={LINE}>{t("share.view.explain")}</p>
      <form
        className="flex w-full flex-col items-start gap-2"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          person.onSubmit();
        }}
      >
        <Input
          type="email"
          size="sm"
          aria-label={t("share.person.email")}
          placeholder={t("share.person.email")}
          value={person.email}
          onValueChange={person.onEmail}
          isInvalid={person.invalid}
          errorMessage={person.invalid ? t("share.person.invalid") : undefined}
          autoComplete="off"
        />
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
        {standing.state === "often" && !email && (
          <p className={LINE} role="status">
            {t("share.view.failed.often")}
          </p>
        )}
        {standing.state === "read" && (
          <Standing
            person={person}
            standing={standing.standing}
            email={email}
            has={has}
          />
        )}
      </form>
    </>
  );
}

function Standing({
  person,
  standing,
  email,
  has,
}: {
  person: PersonShare;
  standing: ViewStanding;
  email: string;
  /** They hold a copy already: sending again replaces it. */
  has: boolean;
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
      {add && standing.mode === "live_blocked" && (
        <Button
          size="sm"
          color={copy ? "default" : "primary"}
          variant={copy ? "bordered" : "solid"}
          radius="md"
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
          <Button
            type="submit"
            size="sm"
            color="primary"
            variant="solid"
            radius="md"
            isLoading={person.pending === "send"}
          >
            {t("share.view.copy.send")}
          </Button>
        </>
      )}
    </>
  );
}

function Outcome({ person }: { person: PersonShare }) {
  const t = exportT();
  const { outcome } = person;
  if (!outcome) return null;
  return (
    <div
      className="flex w-full flex-col items-start gap-2"
      data-person-outcome=""
    >
      <p className={LINE}>{outcome.words}</p>
      {outcome.link && !person.copyFailed && (
        <CopyButton
          text={outcome.link}
          label={t("share.person.copyLink.copy")}
          copiedLabel={t("share.person.copyLink.copied")}
          variant="flat"
          onResult={person.onCopyResult}
        />
      )}
      {outcome.link && person.copyFailed && (
        <>
          <p className="type-meta leading-relaxed text-danger" role="alert">
            {t("share.page.link.copyFailed")}
          </p>
          <Input
            size="sm"
            isReadOnly
            aria-label={t("share.person.copyLink.copy")}
            value={outcome.link}
            onFocus={(event) => (event.target as HTMLInputElement).select()}
          />
        </>
      )}
    </div>
  );
}

const STATUS_WORDS = {
  joined: "share.page.status.joined",
  invited: "share.person.list.invited",
  invite_expired: "share.page.status.inviteExpired",
} as const satisfies Record<ViewCopyHolder["status"], ExportCopyKey>;

function Holders({
  person,
  holders,
  truncated,
}: {
  person: PersonShare;
  holders: readonly ViewCopyHolder[];
  truncated: boolean;
}) {
  const t = exportT();
  const [all, setAll] = useState(false);
  const shown = all ? holders : holders.slice(0, PEOPLE_SHOWN);
  return (
    <>
      <h3 className="pt-1 type-meta font-medium text-foreground">
        {t("share.view.list")}
      </h3>
      <ul className="flex w-full flex-col gap-1">
        {shown.map((holder) => (
          <li key={holder.shareId} data-copy-holder={holder.status}>
            {person.stopping === holder.shareId ? (
              <ConfirmStop holder={holder} person={person} />
            ) : (
              <HolderLine holder={holder} person={person} />
            )}
          </li>
        ))}
      </ul>
      {holders.length > shown.length && (
        <Button size="sm" variant="light" onPress={() => setAll(true)}>
          {t("share.page.showAll", { n: holders.length })}
        </Button>
      )}
      {all && truncated && (
        <p className={LINE}>
          {t("share.page.truncated", { n: holders.length })}
        </p>
      )}
    </>
  );
}

function HolderLine({
  holder,
  person,
}: {
  holder: ViewCopyHolder;
  person: PersonShare;
}) {
  const t = exportT();
  const name = holder.name ?? holder.email;
  return (
    <div className="type-meta flex items-center gap-2">
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-foreground" title={holder.email}>
          {name}
        </span>
        <span className="text-foreground/65">
          {[
            t(STATUS_WORDS[holder.status]),
            ...(holder.sharedAt
              ? [t("share.view.list.on", { date: onDay(holder.sharedAt) })]
              : []),
          ].join(" · ")}
        </span>
      </span>
      <Dropdown placement="bottom-end">
        <DropdownTrigger>
          <Button
            isIconOnly
            size="sm"
            variant="light"
            radius="md"
            aria-label={t("share.page.more", { name })}
          >
            <MoreHorizontal className="h-4 w-4" aria-hidden />
          </Button>
        </DropdownTrigger>
        <DropdownMenu aria-label={t("share.page.more", { name })}>
          {/* Through the field: what the new copy holds is said first. */}
          <DropdownItem
            key="again"
            onPress={() => person.onEmail(holder.email)}
          >
            {t("share.view.again")}
          </DropdownItem>
          <DropdownItem
            key="stop"
            className="text-danger"
            onPress={() => person.onAskStop(holder.shareId)}
          >
            {t("share.public.stop")}
          </DropdownItem>
        </DropdownMenu>
      </Dropdown>
    </div>
  );
}

/** Stop is for good, and does less than it sounds: both said before the press. */
function ConfirmStop({
  holder,
  person,
}: {
  holder: ViewCopyHolder;
  person: PersonShare;
}) {
  const t = exportT();
  return (
    <div role="group" className="flex flex-col items-start gap-2 py-1">
      <p className="type-meta font-medium text-foreground">
        {t("share.page.stop.question", { name: holder.name ?? holder.email })}
      </p>
      <p className={LINE}>{t("share.view.stop.consequence")}</p>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="bordered"
          radius="md"
          autoFocus
          onPress={() => person.onAskStop(null)}
        >
          {t("share.public.stop.cancel")}
        </Button>
        <Button
          size="sm"
          color="danger"
          variant="flat"
          radius="md"
          isLoading={person.pending === "stop"}
          onPress={() => person.onStop(holder)}
        >
          {t("share.public.stop.confirm")}
        </Button>
      </div>
    </div>
  );
}
