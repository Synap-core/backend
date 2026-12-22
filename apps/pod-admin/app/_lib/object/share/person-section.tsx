"use client";

/**
 * Share › Person (founder, 21 Dec 2026): invite ONE person by email to read
 * ONE view, and show who can already view it. Its pure half is
 * `person-share-model.ts`.
 *
 * The door is `shares.share` (audience `guest`, `inviteEmail`), anchored on
 * the view's own project (`views.get` → `projectId`); the people shown are
 * `shares.listShares({anchorProjectId}).people`. The invitation is the
 * pod's: emailed through the Control Plane, spent by the invite page into a
 * read-only guest seat. When no email could go, the invite link is shown
 * ONCE here, to copy; closing the popover drops it. Removing a person has
 * its own door (`shares.removeGuest`) and is a later slice.
 *
 * ONE state per page, held OUTSIDE the popover (`usePersonShare`, from
 * `WithShare`), like the Public copy section.
 */

import { useCallback, useId, useState } from "react";
import { Button, Input } from "@heroui/react";
import { trpc } from "../../../../lib/trpc";
import { CopyButton } from "../../copy-button";
import { exportT, type ExportCopyKey } from "../export/copy";
import {
  inviteLinkPath,
  outcomeOf,
  personSectionView,
  refusalOf,
  validEmail,
  type PersonListRead,
  type PersonRefusal,
  type PersonRow,
  type PersonSectionView,
  type PersonSend,
  type PersonViewRead,
} from "./person-share-model";

/** What Share can invite a person to read. A view, today. */
export interface PersonSubject {
  resourceType: "view";
  resourceId: string;
}

export interface PersonShare {
  view: PersonSectionView;
  email: string;
  onEmail: (value: string) => void;
  onOpen: () => void;
  onInvite: () => void;
  onRetry: () => void;
  onCopyResult: (ok: boolean) => void;
}

const REFUSED_WORDS = {
  pinned: "share.person.refused.pinned",
  notAllowed: "share.person.refused.notAllowed",
  policy: "share.person.refused.policy",
  email: "share.person.refused.email",
  other: "share.person.refused.other",
} as const satisfies Record<PersonRefusal, ExportCopyKey>;

/** The person section's reads and acts, for `subject`. Hold ONCE per page. */
export function usePersonShare(
  subject: PersonSubject,
  say: (words: string) => void
): PersonShare {
  const t = exportT();
  const [opened, setOpened] = useState(false);
  const [email, setEmail] = useState("");
  const [send, setSend] = useState<PersonSend>({ state: "idle" });

  const viewQuery = trpc.views.get.useQuery(
    { id: subject.resourceId, includeContent: false },
    { enabled: opened, retry: false }
  );
  const projectId =
    (viewQuery.data as { view?: { projectId?: string | null } } | undefined)
      ?.view?.projectId ?? null;
  const view: PersonViewRead = !opened
    ? { state: "idle" }
    : viewQuery.error
      ? { state: "failed" }
      : viewQuery.data
        ? { state: "read", projectId }
        : { state: "loading" };

  const listQuery = trpc.shares.listShares.useQuery(
    { anchorProjectId: projectId ?? "" },
    { enabled: opened && !!projectId, retry: false }
  );
  const list: PersonListRead =
    !opened || !projectId
      ? { state: "idle" }
      : listQuery.error
        ? { state: "failed" }
        : listQuery.data
          ? {
              state: "read",
              truncated: Boolean(
                (listQuery.data as { truncated?: boolean }).truncated
              ),
              people: (
                (listQuery.data as { people?: unknown[] | null }).people ?? []
              ).map((p) => {
                const person = p as {
                  status: "joined" | "invited";
                  userId: string | null;
                  inviteId: string | null;
                  displayName: string;
                };
                return {
                  key: person.userId ?? person.inviteId ?? person.displayName,
                  name: person.displayName,
                  status: person.status,
                } satisfies PersonRow;
              }),
            }
          : { state: "loading" };

  const share = trpc.shares.share.useMutation();

  const onOpen = useCallback(() => {
    setOpened(true);
    // Functional, so a re-open from idle is no state change (no render loop).
    setSend((s) => (s.state === "idle" ? s : { state: "idle" }));
  }, []);

  const onInvite = () => {
    if (send.state === "sending" || !projectId) return;
    const address = email.trim();
    if (!validEmail(address)) {
      setSend({ state: "invalid" });
      return;
    }
    setSend({ state: "sending" });
    say(t("share.person.sending"));
    void (async () => {
      try {
        const result = await share.mutateAsync({
          resourceType: subject.resourceType,
          resourceId: subject.resourceId,
          anchorProjectId: projectId,
          audience: "guest",
          inviteEmail: address,
        });
        const outcome = outcomeOf(result, address.toLowerCase());
        if (!outcome) {
          setSend({ state: "failed" });
          say(t("share.person.failed"));
          return;
        }
        setSend({ state: "done", outcome });
        setEmail("");
        say(t("share.person.sent", { email: outcome.email }));
        // The list is only re-read: a failed re-read shows as its own failure.
        void listQuery.refetch().catch(() => undefined);
      } catch (error) {
        const reason = refusalOf(error);
        setSend({ state: "refused", reason });
        say(t(REFUSED_WORDS[reason]));
      }
    })();
  };

  return {
    view: personSectionView({ opened, view, list, send }),
    email,
    onEmail: (value) => {
      setEmail(value);
      setSend((s) => (s.state === "invalid" ? { state: "idle" } : s));
    },
    onOpen,
    onInvite,
    onRetry: () => {
      if (viewQuery.error) void viewQuery.refetch();
      if (listQuery.error) void listQuery.refetch();
    },
    onCopyResult: (ok) =>
      say(t(ok ? "share.person.copyLink.copied" : "share.link.copyFailed")),
  };
}

const LINE = "text-[12.5px] leading-relaxed text-foreground/65";

function SendLine({
  send,
  person,
  t,
}: {
  send: PersonSend;
  person: PersonShare;
  t: ReturnType<typeof exportT>;
}) {
  switch (send.state) {
    case "invalid":
      return (
        <p className="text-[12.5px] leading-relaxed text-danger" role="alert">
          {t("share.person.invalid")}
        </p>
      );
    case "sending":
      return (
        <p className={LINE} role="status">
          {t("share.person.sending")}
        </p>
      );
    case "refused":
      return (
        <p
          className="text-[12.5px] leading-relaxed text-danger"
          role="alert"
          data-person-refused={send.reason}
        >
          {t(REFUSED_WORDS[send.reason])}
        </p>
      );
    case "failed":
      return (
        <p className="text-[12.5px] leading-relaxed text-danger" role="alert">
          {t("share.person.failed")}
        </p>
      );
    case "done": {
      const { outcome } = send;
      const e = { email: outcome.email };
      switch (outcome.kind) {
        case "sent":
          return (
            <p className={LINE} data-person-done="sent">
              {t("share.person.sent", e)}
            </p>
          );
        case "alreadyInvited":
          return (
            <p className={LINE} data-person-done="alreadyInvited">
              {t("share.person.alreadyInvited", e)}
            </p>
          );
        case "alreadyMember":
          return (
            <p className={LINE} data-person-done="alreadyMember">
              {t("share.person.alreadyMember", e)}
            </p>
          );
        case "proposed":
          return (
            <p className={LINE} data-person-done="proposed">
              {t("share.person.proposed", e)}
            </p>
          );
        case "copyLink":
          return (
            <div
              className="flex flex-col items-start gap-2"
              data-person-done="copyLink"
            >
              <p className={LINE}>{t("share.person.copyLink", e)}</p>
              {outcome.why && (
                <p className={LINE}>
                  {t("share.person.copyLink.why", { why: outcome.why })}
                </p>
              )}
              {outcome.token && (
                <>
                  <p className={LINE}>{t("share.person.copyLink.once")}</p>
                  <CopyButton
                    text={new URL(
                      inviteLinkPath(outcome.token),
                      window.location.origin
                    ).toString()}
                    label={t("share.person.copyLink.copy")}
                    copiedLabel={t("share.person.copyLink.copied")}
                    variant="flat"
                    onResult={person.onCopyResult}
                  />
                </>
              )}
            </div>
          );
      }
      return null;
    }
    default:
      return null;
  }
}

function PeopleList({
  list,
  shown,
  more,
  onRetry,
  t,
}: {
  list: PersonListRead;
  shown: PersonRow[];
  more: number;
  onRetry: () => void;
  t: ReturnType<typeof exportT>;
}) {
  if (list.state === "failed")
    return (
      <>
        <p className={LINE} data-person-list="failed">
          {t("share.person.list.failed")}
        </p>
        <Button size="sm" variant="bordered" radius="md" onPress={onRetry}>
          {t("share.person.list.retry")}
        </Button>
      </>
    );
  if (list.state !== "read") return null;
  if (shown.length === 0)
    return (
      <p className={LINE} data-person-list="empty">
        {t("share.person.list.none")}
      </p>
    );
  return (
    <ul className="flex w-full flex-col gap-1" data-person-list="read">
      {shown.map((p) => (
        <li
          key={p.key}
          className="flex items-baseline justify-between gap-2 text-[12.5px]"
        >
          <span className="min-w-0 truncate text-foreground">{p.name}</span>
          <span className="shrink-0 text-foreground/55">
            {t(
              p.status === "joined"
                ? "share.person.list.joined"
                : "share.person.list.invited"
            )}
          </span>
        </li>
      ))}
      {more > 0 && (
        <li className={LINE}>{t("share.person.list.more", { count: more })}</li>
      )}
    </ul>
  );
}

export function PersonSection({ person }: { person: PersonShare }) {
  const t = exportT();
  const headingId = useId();
  const { view } = person;
  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col items-start gap-2"
      data-person-section={view.kind}
    >
      <h2 id={headingId} className="text-[13px] font-medium text-foreground">
        {t("share.person.title")}
      </h2>
      {view.kind === "checking" && (
        <p className={LINE} role="status">
          {t("share.person.checking")}
        </p>
      )}
      {view.kind === "unread" && (
        <>
          <p className={LINE}>{t("share.person.unread")}</p>
          <Button
            size="sm"
            variant="bordered"
            radius="md"
            onPress={person.onRetry}
          >
            {t("share.person.retry")}
          </Button>
        </>
      )}
      {view.kind === "noProject" && (
        <p className={LINE} data-person-no-project="">
          {t("share.person.noProject")}
        </p>
      )}
      {view.kind === "form" && (
        <>
          <p className={LINE}>{t("share.person.explain")}</p>
          <form
            className="flex w-full flex-col items-start gap-2"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              person.onInvite();
            }}
          >
            <Input
              type="email"
              size="sm"
              label={t("share.person.email")}
              value={person.email}
              onValueChange={person.onEmail}
              isInvalid={view.send.state === "invalid"}
              autoComplete="off"
            />
            <Button
              type="submit"
              size="sm"
              color="primary"
              variant="solid"
              radius="md"
              isLoading={view.send.state === "sending"}
              isDisabled={person.email.trim().length === 0}
            >
              {t("share.person.invite")}
            </Button>
          </form>
          <SendLine send={view.send} person={person} t={t} />
          <h3 className="pt-1 text-[12.5px] font-medium text-foreground">
            {t("share.person.list.title")}
          </h3>
          <PeopleList
            list={view.list}
            shown={view.shown}
            more={view.more}
            onRetry={person.onRetry}
            t={t}
          />
        </>
      )}
    </section>
  );
}
