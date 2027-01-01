"use client";

/**
 * Share, open: ONE list first (what is shared now, then what can be done),
 * each form one step further (founder, 31 Dec 2026, pod document 28255971).
 * No filled button on the list; at most one on a step.
 *
 *   home        the public link and the people who have it, then Invite, Public
 *               link, Download, and the link for the team
 *   invite      one address (`people-steps.tsx`, a view's `view-people-steps.tsx`)
 *   public      create it, or copy, update and stop it (`public-step.tsx`)
 *   person      send them what is new, copy their link, stop
 *   download    a document's PDF, Markdown and Print (`download-step.tsx`)
 *   stop…       what stopping does, and the one press that does it
 *
 * The same for every object; each draws only what it can do (`ShareState`): a
 * web page all of it, its PDF made from its row; any other document its public
 * link and its copies; a view its people; anything else the link for the team.
 *
 * Nothing that could not be read is said to be "not shared": ONE line says so,
 * with ONE Try again that asks again for all of it, and what depends on it is
 * not offered.
 */

import { useState, type ReactNode } from "react";
import { Button } from "@heroui/react";
import { Globe, Link as LinkIcon, User, UserPlus } from "lucide-react";
import { ambientCatalogLocale } from "@synap-core/types/i18n";
import { resolveActionLabel } from "@synap-core/types/vocabulary";
import { ResourceRowError } from "../../../(admin)/components/resource-row";
import { CopyButton } from "../../copy-button";
import type { PageSettings } from "../content/made-page";
import { exportT } from "../export/copy";
import type { PdfExportReceipt } from "../export/export-model";
import { initials } from "../provenance-chips";
import { DownloadRow, DownloadStep, FileRow, PdfRow } from "./download-step";
import { standingOf } from "./page-people-model";
import { NotSendable, offeredFor, type PageSending } from "./page-sending";
import { publicVersion } from "./page-sending-model";
import {
  InviteStep,
  PersonStep,
  personIsBehind,
  personLine,
} from "./people-steps";
import type { PublicSectionView } from "./public-section-model";
import { PublicStep, linkIsOld, linksOffWords } from "./public-step";
import type { ShareState } from "./share-menu";
import { StepFrame } from "./step-frame";
import { LINE, StepFailure, StepRow, StillRow, StopStep } from "./step-parts";
import { REFUSED_WORDS, publicFailedWords } from "./use-public-copy";
import { peopleFailedWords, type Invited } from "./use-page-people";
import { viewFailedWords } from "./use-person-share";
import { HolderStep, ViewInviteStep, holderLine } from "./view-people-steps";

/** People listed before "Show all": the list's fullest state keeps to 15 controls. */
export const PEOPLE_LISTED = 4;

type Step =
  | { at: "home" | "invite" | "public" | "stopPublic" | "download" }
  | { at: "person" | "stopPerson"; shareId: string };

const HOME: Step = { at: "home" };

/** The step Back leads to. */
const before = (step: Step): Step =>
  step.at === "stopPublic"
    ? { at: "public" }
    : step.at === "stopPerson"
      ? { at: "person", shareId: step.shareId }
      : HOME;

/** The row of the list a step was opened from. */
const rowOf = (step: Step): string =>
  "shareId" in step
    ? step.shareId
    : step.at === "stopPublic"
      ? "public"
      : step.at;

export interface ShareStepsProps {
  share: ShareState;
  /** A page made from a document. */
  made?: boolean;
  /** The paper a page's PDF is made on; undefined for slides, their own sheet. */
  paper?: PageSettings;
  spaceName?: string | null;
  /** What anybody who opens it, or its PDF, sees otherwise than here. */
  note?: ReactNode;
  /** What a public link shows that its owner should know. */
  publicNote?: ReactNode;
  /** The object's own address, for who already has access. */
  link: string;
  /** The PDF that was already here when Share closed: not offered again. */
  seenPdf?: PdfExportReceipt | null;
  /** The list's name, where "Share" is not enough. */
  title?: string;
  /** Off the list, back to what led to it. */
  onOut?: () => void;
  /** In a sheet: Close, beside the title. */
  onClose?: () => void;
}

/** May it go to somebody, and may its PDF be made? Only a page has to say. */
const offers = (sending: PageSending | null, made: boolean) =>
  sending ? offeredFor(sending, made) : { send: true, pdf: true };

export function ShareSteps(props: ShareStepsProps) {
  const { share, made = false, spaceName = null, seenPdf = null } = props;
  const { sending, people, publicCopy, download, person: copies } = share;
  const t = exportT();
  const [asked, setAsked] = useState<Step>(HOME);
  const [cameFrom, setCameFrom] = useState<string | null>(null);
  /** Copying a public or a personal link failed: said where the link is. */
  const [copyFailed, setCopyFailed] = useState(false);
  /** The list says what the invitation just sent came to. */
  const [invited, setInvited] = useState(false);
  const offered = offers(sending, made);

  const listing = people?.read.state === "read" ? people.read.data : null;
  const holders =
    copies?.copies.state === "read" ? copies.copies.data.people : [];
  const whose = "shareId" in asked ? asked.shareId : null;
  const person = listing?.people.find((p) => p.shareId === whose);
  const holder = holders.find((h) => h.shareId === whose);
  const somebody = person ?? holder;
  // What a step is about may be gone: somebody else stopped it.
  const live = publicCopy?.view.kind === "live";
  const step: Step =
    ("shareId" in asked && !somebody) || (asked.at === "stopPublic" && !live)
      ? HOME
      : asked;

  /** `keep`: what an act just came to is said on the step it leads to. */
  const go = (next: Step, { keep = false }: { keep?: boolean } = {}) => {
    setCameFrom(next.at === "home" ? rowOf(asked) : null);
    if (!keep) {
      people?.onLeave();
      copies?.onLeave();
      publicCopy?.onLeave();
      setInvited(false);
    }
    setCopyFailed(false);
    setAsked(next);
  };
  /** Its link is to be sent by hand: straight to it; else the list says it. */
  const onInvited = (came: Invited | null) => {
    if (!came) return;
    setInvited(true);
    go(
      came.kind === "copyLink" && came.shareId
        ? { at: "person", shareId: came.shareId }
        : HOME,
      { keep: true }
    );
  };
  const onStopped = (ok: boolean) => {
    if (ok) go(HOME, { keep: true });
  };
  const copied = (say: (ok: boolean) => void) => (ok: boolean) => {
    setCopyFailed(!ok);
    say(ok);
  };
  const inviteAgain = (email: string, onEmail: (value: string) => void) => {
    go({ at: "invite" });
    onEmail(email);
  };
  const named = somebody ? (somebody.name ?? somebody.email) : "";

  const steps: Record<Step["at"], () => { title: string; body: ReactNode }> = {
    home: () => ({
      title:
        props.title ??
        resolveActionLabel("share", "imperative", ambientCatalogLocale()),
      body: (
        <Home
          {...props}
          offered={offered}
          invited={invited}
          onStep={go}
          onPublicCopied={(ok) => {
            publicCopy?.onCopyResult(ok);
            // Copied by hand instead: its step has the link to select.
            if (!ok) {
              go({ at: "public" });
              setCopyFailed(true);
            }
          }}
        />
      ),
    }),
    invite: () => ({
      title: t("share.invite"),
      body:
        people && sending ? (
          <InviteStep
            people={people}
            listed={listing?.people ?? []}
            sending={sending}
            onInvite={(input) => void people.onInvite(input).then(onInvited)}
          />
        ) : (
          copies && (
            <ViewInviteStep
              person={copies}
              holders={holders}
              link={props.link}
              linkFailed={copyFailed}
              onLinkCopied={copied(share.onCopyResult)}
              onSend={() => void copies.onSubmit().then(onInvited)}
            />
          )
        ),
    }),
    public: () => ({
      title: t("share.public.title"),
      body: publicCopy && (
        <PublicStep
          copy={publicCopy}
          sending={sending}
          maySend={offered.send}
          spaceName={spaceName}
          note={props.publicNote}
          copyFailed={copyFailed}
          onCopyResult={copied(publicCopy.onCopyResult)}
          onAskStop={() => go({ at: "stopPublic" })}
        />
      ),
    }),
    stopPublic: () => ({
      title: t("share.link.stop.title"),
      body: publicCopy && (
        <StopStep
          consequence={t("share.link.stop.consequence")}
          failure={
            publicCopy.failure && publicFailedWords(publicCopy.failure, false)
          }
          busy={publicCopy.pending === "stop"}
          onStop={() => void publicCopy.onStop().then(onStopped)}
        />
      ),
    }),
    download: () => ({
      title: t("share.download.title"),
      body: download && <DownloadStep download={download} seen={seenPdf} />,
    }),
    person: () => ({
      title: named,
      body:
        people && sending && person ? (
          <PersonStep
            person={person}
            allowed={listing?.allowed ?? false}
            people={people}
            sending={sending}
            maySend={offered.send}
            copyFailed={copyFailed}
            onCopyResult={copied(people.onCopyResult)}
            onInviteAgain={() => inviteAgain(person.email, people.onEmail)}
            onAskStop={() => go({ at: "stopPerson", shareId: person.shareId })}
          />
        ) : (
          copies &&
          holder && (
            <HolderStep
              holder={holder}
              person={copies}
              copyFailed={copyFailed}
              onCopyResult={copied(copies.onCopyResult)}
              onSendAgain={() => inviteAgain(holder.email, copies.onEmail)}
              onAskStop={() =>
                go({ at: "stopPerson", shareId: holder.shareId })
              }
            />
          )
        ),
    }),
    stopPerson: () => ({
      title: t("share.page.stop.question", { name: named }),
      body:
        people && person ? (
          <StopStep
            consequence={t("share.person.stop.consequence", { name: named })}
            failure={people.failure && peopleFailedWords(people.failure)}
            busy={people.pending?.act === "stop"}
            onStop={() => void people.onStop(person).then(onStopped)}
          />
        ) : (
          copies &&
          holder && (
            <StopStep
              consequence={t("share.view.stop.consequence")}
              failure={copies.failure && viewFailedWords(copies.failure)}
              busy={copies.pending === "stop"}
              onStop={() => void copies.onStop(holder).then(onStopped)}
            />
          )
        ),
    }),
  };
  const { title, body } = steps[step.at]();
  return (
    <StepFrame
      at={"shareId" in step ? `${step.at}:${step.shareId}` : step.at}
      cameFrom={cameFrom}
      title={title}
      settled={!people?.pending && !copies?.pending && !publicCopy?.pending}
      download={download}
      onBack={() => go(before(step))}
      onOut={props.onOut}
      onClose={props.onClose}
    >
      {body}
    </StepFrame>
  );
}

/** Somebody who has it, as the list shows them. */
interface Row {
  shareId: string;
  name: string | null;
  email: string;
  line: string;
  warns: boolean;
}

/** Everybody the object was given to by name, a page's or a view's. */
function rowsOf(
  { people, person: copies, sending }: ShareState,
  maySend: boolean
): { rows: Row[]; truncated: boolean } {
  const t = exportT();
  if (people?.read.state === "read") {
    const { allowed, truncated } = people.read.data;
    return {
      truncated,
      rows: people.read.data.people.map((p) => {
        const old =
          maySend && sending !== null && personIsBehind(p, allowed, sending);
        return {
          ...p,
          line: old ? t("share.page.status.behind") : personLine(p, allowed),
          warns: old || standingOf(p, allowed) === "blocked",
        };
      }),
    };
  }
  if (copies?.copies.state === "read") {
    const { truncated } = copies.copies.data;
    return {
      truncated,
      rows: copies.copies.data.people.map((h) => ({
        ...h,
        line: holderLine(h),
        warns: false,
      })),
    };
  }
  return { rows: [], truncated: false };
}

/** What Share asked the pod: is an answer still to come, and what failed. */
function readsOf({ sending, people, publicCopy, person: copies }: ShareState) {
  const t = exportT();
  const failed = [
    ...(sending?.read.state === "failed"
      ? [{ words: t("share.sends.unread"), retry: sending.onRetry }]
      : []),
    ...(people?.read.state === "failed"
      ? [{ words: t("share.page.unread"), retry: people.onRetry }]
      : []),
    ...(copies?.copies.state === "failed"
      ? [{ words: t("share.view.listUnread"), retry: copies.onRetry }]
      : []),
    ...(publicCopy?.view.kind === "unread"
      ? [{ words: t("share.link.unread"), retry: publicCopy.onRetry }]
      : []),
  ];
  const waits =
    people?.read.state === "idle" ||
    people?.read.state === "loading" ||
    copies?.copies.state === "loading" ||
    publicCopy?.view.kind === "checking";
  return {
    // A page still being asked what it sends says that instead.
    checking: waits && sending?.read.state !== "loading",
    unread: failed.length > 0 && {
      words: failed.length > 1 ? t("share.now.unread") : failed[0]!.words,
      retry: () => failed.forEach((read) => read.retry()),
    },
  };
}

function Home({
  share,
  paper,
  spaceName = null,
  link,
  seenPdf = null,
  note,
  offered,
  invited,
  onStep,
  onPublicCopied,
}: ShareStepsProps & {
  offered: { send: boolean; pdf: boolean };
  invited: boolean;
  onStep: (step: Step) => void;
  onPublicCopied: (ok: boolean) => void;
}) {
  const t = exportT();
  const { sending, people, publicCopy, download, person: copies } = share;
  const view = publicCopy?.view;
  const { rows, truncated } = rowsOf(share, offered.send);
  const { checking, unread } = readsOf(share);
  const isLive = view?.kind === "live";
  const old = isLive && offered.send && linkIsOld(view, sending);
  // Said whatever the list then says: it may not have been read again.
  const came = invited ? (people?.outcome ?? copies?.outcome) : null;
  const invite = inviteOf(share);
  return (
    <>
      <div className="flex flex-col gap-1 px-2 empty:hidden">
        {note}
        {sending && <NotSendable sending={sending} />}
        {checking && (
          <p className={LINE} role="status">
            {t(
              copies
                ? "share.view.loading"
                : people
                  ? "share.now.checking"
                  : "share.public.checking"
            )}
          </p>
        )}
        {unread && (
          <ResourceRowError
            compact
            message={unread.words}
            onRetry={unread.retry}
          />
        )}
        {came && (
          <p className={LINE} data-share-invited="">
            {came.words}
          </p>
        )}
      </div>
      {(isLive || rows.length > 0) && (
        <section aria-label={t("share.now")} data-shared-list="">
          <p
            aria-hidden
            className="type-meta px-2 pb-1 pt-1 text-foreground/65"
          >
            {t("share.now")}
          </p>
          {isLive && (
            <StepRow
              row="public"
              icon={Globe}
              live
              title={t("share.public.title")}
              line={t(
                view.pagesOff
                  ? "share.link.shows.nothing"
                  : old
                    ? "share.link.shows.old"
                    : "share.link.shows"
              )}
              warns={view.pagesOff || old}
              onPress={() => onStep({ at: "public" })}
              beside={
                view.link && (
                  <CopyButton
                    text={view.link}
                    label={t("share.copy")}
                    copiedLabel={t("share.copied")}
                    ariaLabel={t("share.public.link.copy")}
                    onResult={onPublicCopied}
                  />
                )
              }
            />
          )}
          <PeopleRows
            rows={rows}
            truncated={truncated}
            onPress={(shareId) => onStep({ at: "person", shareId })}
          />
          <Rule />
        </section>
      )}
      {/* The line under what can be done, when anything can. */}
      <div className="flex flex-col after:mx-2 after:my-2 after:block after:border-t after:border-foreground/[0.08] after:content-[''] empty:hidden">
        {offered.send && (
          <>
            {invite && (
              <InviteRow
                why={invite.why}
                another={rows.length > 0}
                onStep={onStep}
              />
            )}
            {view && !share.file && (
              <PublicRow view={view} spaceName={spaceName} onStep={onStep} />
            )}
          </>
        )}
        {share.file && <FileRow file={share.file} />}
        {offered.pdf &&
          !share.file &&
          download &&
          (sending ? (
            <PdfRow
              download={download}
              seen={seenPdf}
              line={pdfDiffers(sending)}
              onMake={() => download.makePdf(paper)}
            />
          ) : (
            <DownloadRow
              download={download}
              seen={seenPdf}
              onOpen={() => onStep({ at: "download" })}
            />
          ))}
      </div>
      <CopyButton
        text={link}
        label={t("share.team")}
        copiedLabel={t("share.link.copied")}
        icon={LinkIcon}
        variant="light"
        className="justify-start px-2 text-foreground/80"
        onResult={share.onCopyResult}
      />
      {share.copyFailed && (
        <div className="px-2" data-share-copy-failed="">
          <StepFailure words={t("share.link.copyFailed")} />
        </div>
      )}
    </>
  );
}

const Rule = () => (
  <div aria-hidden className="mx-2 my-2 border-t border-foreground/[0.08]" />
);

function PeopleRows({
  rows,
  truncated,
  onPress,
}: {
  rows: readonly Row[];
  truncated: boolean;
  onPress: (shareId: string) => void;
}) {
  const t = exportT();
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, PEOPLE_LISTED);
  return (
    <>
      {shown.map((p) => (
        <StepRow
          key={p.shareId}
          row={p.shareId}
          icon={User}
          person
          initials={p.name ? initials(p.name) : undefined}
          title={p.name ?? p.email}
          line={p.line}
          warns={p.warns}
          onPress={() => onPress(p.shareId)}
        />
      ))}
      {rows.length > shown.length && (
        <Button
          size="sm"
          variant="light"
          radius="md"
          className="ms-1"
          onPress={() => setAll(true)}
        >
          {t("share.page.showAll", { n: rows.length })}
        </Button>
      )}
      {all && truncated && (
        <p className={`${LINE} px-2`}>
          {t("share.page.truncated", { n: rows.length })}
        </p>
      )}
    </>
  );
}

/** Can somebody be invited? `why`: they can't, and the reason. Null: not known. */
function inviteOf({
  people,
  person: copies,
}: ShareState): { why: string | null } | null {
  const t = exportT();
  if (people?.read.state === "refused")
    return {
      why: t(
        people.read.why === "noSpace"
          ? "share.page.noSpace"
          : "share.page.notAllowed"
      ),
    };
  if (people?.read.state === "read")
    return {
      why: people.read.data.allowed ? null : t("share.person.refused.policy"),
    };
  if (copies?.copies.state === "refused")
    return { why: t("share.view.notAllowed") };
  return copies?.copies.state === "read" ? { why: null } : null;
}

function InviteRow({
  why,
  another,
  onStep,
}: {
  why: string | null;
  another: boolean;
  onStep: (step: Step) => void;
}) {
  const t = exportT();
  return why ? (
    <StillRow
      row="invite"
      icon={UserPlus}
      title={t("share.invite")}
      line={why}
    />
  ) : (
    <StepRow
      row="invite"
      icon={UserPlus}
      title={t(another ? "share.invite.else" : "share.invite")}
      onPress={() => onStep({ at: "invite" })}
    />
  );
}

/**
 * No link is live: the step that makes one, or who can. Nothing for what nobody
 * can give a link to (`notText`).
 */
function PublicRow({
  view,
  spaceName,
  onStep,
}: {
  view: PublicSectionView;
  spaceName: string | null;
  onStep: (step: Step) => void;
}) {
  const t = exportT();
  const why =
    view.kind === "refused"
      ? t(REFUSED_WORDS[view.reason])
      : view.kind === "policyOff" && !view.canAllow
        ? linksOffWords(spaceName, view.askWho)
        : view.kind === "notAllowed"
          ? t("share.public.notAllowed")
          : null;
  if (why)
    return (
      <StillRow
        row="public"
        icon={Globe}
        title={t("share.public.title")}
        line={why}
      />
    );
  if (view.kind !== "off" && view.kind !== "policyOff") return null;
  return (
    <StepRow
      row="public"
      icon={Globe}
      title={t("share.public.title")}
      onPress={() => onStep({ at: "public" })}
    />
  );
}

/**
 * How a page's PDF is not the page as it is on screen: said before it is made,
 * and still there once it is.
 */
function pdfDiffers({ read }: PageSending): string | undefined {
  const t = exportT();
  if (read.state !== "read") return undefined;
  const release = publicVersion(read.data);
  return release?.kind === "release" && release.older
    ? t("share.pdf.release")
    : read.runsScripts
      ? t("share.pdf.scripts")
      : undefined;
}
