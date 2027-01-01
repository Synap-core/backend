"use client";

/**
 * Share on a web page, open: ONE list first (what is shared now, then what can
 * be done), each form one step further (founder, 31 Dec 2026, pod document
 * 28255971). No filled button on the list; at most one on a step.
 *
 *   home        the public link and the people who have it, then Invite, Public
 *               link, Download as PDF, and the link for the team
 *   invite      one address (`people-steps.tsx`)
 *   public      create it, or copy, update and stop it (`public-step.tsx`)
 *   person      send them the new version, copy their link, stop
 *   stop…       what stopping does, and the one press that does it
 *
 * Back, and Esc, go one step back; Esc on the list closes (the popover's own).
 * Focus goes into each step, and back to the row it was opened from.
 *
 * Nothing that could not be read is said to be "not shared": its line says so,
 * with Retry, and what depends on it is not offered.
 */

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button, Spinner } from "@heroui/react";
import {
  Check,
  Download,
  Globe,
  Link as LinkIcon,
  User,
  UserPlus,
} from "lucide-react";
import Link from "next/link";
import { ambientCatalogLocale } from "@synap-core/types/i18n";
import { resolveActionLabel } from "@synap-core/types/vocabulary";
import { navHref } from "../../../../lib/console-nav";
import { ResourceRowError } from "../../../(admin)/components/resource-row";
import { CopyButton } from "../../copy-button";
import { objectPage } from "../content/markdown-model";
import type { PageSettings } from "../content/made-page";
import { exportT } from "../export/copy";
import type { DocumentDownload } from "../export/download-section";
import type { PdfExportReceipt } from "../export/export-model";
import { initials } from "../provenance-chips";
import { standingOf, type PagePerson } from "./page-people-model";
import { NotSendable, offeredFor, type PageSending } from "./page-sending";
import { publicVersion } from "./page-sending-model";
import {
  InviteStep,
  PersonStep,
  StopPersonStep,
  personIsBehind,
  personLine,
} from "./people-steps";
import {
  PublicStep,
  StopPublicStep,
  linkIsOld,
  linksOffWords,
} from "./public-step";
import { REFUSED_WORDS, type PublicCopy } from "./public-section";
import { LINE, StepFailure, StepHead, StepRow, StillRow } from "./step-parts";
import type { PagePeople } from "./use-page-people";

/** People listed before "Show all": the list's fullest state keeps to 15 controls. */
export const PEOPLE_LISTED = 4;

type Step =
  | { at: "home" | "invite" | "public" | "stopPublic" }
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
  "shareId" in step ? step.shareId : step.at === "invite" ? "invite" : "public";

export interface PageShareStepsProps {
  sending: PageSending;
  people: PagePeople;
  publicCopy: PublicCopy;
  download: DocumentDownload;
  /** A page made from a document. */
  made: boolean;
  /** The paper its PDF is made on; undefined for slides, their own sheet. */
  paper: PageSettings | undefined;
  spaceName: string | null;
  /** What anybody who opens it, or its PDF, sees otherwise than here. */
  note?: ReactNode;
  /** What a public link shows that its owner should know. */
  publicNote?: ReactNode;
  /** The page's own address, for who already has access. */
  link: string;
  /** Copying `link` failed (`ShareState.copyFailed`). */
  linkFailed: boolean;
  onLinkCopied: (ok: boolean) => void;
  /** The PDF that was already here when Share closed: not offered again. */
  seenPdf: PdfExportReceipt | null;
  /** In a sheet: Close, beside the title. */
  onClose?: () => void;
}

export function PageShareSteps(props: PageShareStepsProps) {
  const { sending, people, publicCopy, made, onClose } = props;
  const t = exportT();
  const [asked, setAsked] = useState<Step>(HOME);
  /** Copying a public or a personal link failed: said where the link is. */
  const [copyFailed, setCopyFailed] = useState(false);
  /** The list says what the invitation just sent came to. */
  const [invited, setInvited] = useState(false);
  const offered = offeredFor(sending, made);

  const listing = people.read.state === "read" ? people.read.data : null;
  const person =
    "shareId" in asked
      ? listing?.people.find((p) => p.shareId === asked.shareId)
      : undefined;
  // What a step is about may be gone: somebody else stopped it.
  const live = publicCopy.view.kind === "live";
  const step: Step =
    ("shareId" in asked && !person) || (asked.at === "stopPublic" && !live)
      ? HOME
      : asked;

  const root = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const cameFrom = useRef<string | null>(null);
  /** `keep`: what an act just came to is said on the step it leads to. */
  const go = (next: Step, { keep = false }: { keep?: boolean } = {}) => {
    cameFrom.current = next.at === "home" ? rowOf(asked) : null;
    if (!keep) {
      people.onLeave();
      publicCopy.onLeave();
      setInvited(false);
    }
    setCopyFailed(false);
    setAsked(next);
  };

  // Focus follows: into a step, to its field or its name; back on the list, to
  // the row it was opened from; and never lost with a button an act took away.
  const key = "shareId" in step ? `${step.at}:${step.shareId}` : step.at;
  const shown = useRef(key);
  const settled = people.pending === null && publicCopy.pending === null;
  const opened = useRef(false);
  useEffect(() => {
    // Opening is the panel's own: it takes the focus in.
    if (!opened.current) {
      opened.current = true;
      return;
    }
    const moved = shown.current !== key;
    shown.current = key;
    const at = document.activeElement;
    if (!moved && (!settled || (at && at !== document.body))) return;
    const row = [
      ...(root.current?.querySelectorAll<HTMLElement>("[data-share-row]") ??
        []),
    ].find((el) => el.dataset.shareRow === cameFrom.current);
    const field = root.current?.querySelector<HTMLElement>(
      "input:not([readonly])"
    );
    const to = !moved
      ? heading.current
      : key === "home"
        ? (row ?? heading.current)
        : (field ?? heading.current);
    to?.focus({ preventScroll: true });
  }, [key, settled, props.download.state.running, props.download.receipt]);

  const copied = (say: (ok: boolean) => void) => (ok: boolean) => {
    setCopyFailed(!ok);
    say(ok);
  };
  const named = person ? (person.name ?? person.email) : "";
  const back = () => go(before(step));

  const steps: Record<Step["at"], () => { title: string; body: ReactNode }> = {
    home: () => ({
      title: resolveActionLabel("share", "imperative", ambientCatalogLocale()),
      body: (
        <Home
          {...props}
          offered={offered}
          invited={invited}
          onStep={go}
          onPublicCopied={(ok) => {
            publicCopy.onCopyResult(ok);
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
      body: (
        <InviteStep
          people={people}
          listed={listing?.people ?? []}
          sending={sending}
          onInvite={(input) =>
            void people.onInvite(input).then((came) => {
              if (!came) return;
              setInvited(true);
              // Its link is to be sent by hand: straight to it.
              go(
                came.kind === "copyLink" && came.shareId
                  ? { at: "person", shareId: came.shareId }
                  : HOME,
                { keep: true }
              );
            })
          }
        />
      ),
    }),
    public: () => ({
      title: t("share.public.title"),
      body: (
        <PublicStep
          copy={publicCopy}
          sending={sending}
          maySend={offered.send}
          spaceName={props.spaceName}
          note={props.publicNote}
          copyFailed={copyFailed}
          onCopyResult={copied(publicCopy.onCopyResult)}
          onAskStop={() => go({ at: "stopPublic" })}
        />
      ),
    }),
    stopPublic: () => ({
      title: t("share.link.stop.title"),
      body: (
        <StopPublicStep
          copy={publicCopy}
          onStop={() =>
            void publicCopy
              .onStop()
              .then((ok) => ok && go(HOME, { keep: true }))
          }
        />
      ),
    }),
    person: () => ({
      title: named,
      body: person && (
        <PersonStep
          person={person}
          allowed={listing?.allowed ?? false}
          people={people}
          sending={sending}
          maySend={offered.send}
          copyFailed={copyFailed}
          onCopyResult={copied(people.onCopyResult)}
          onInviteAgain={() => {
            go({ at: "invite" });
            people.onEmail(person.email);
          }}
          onAskStop={() => go({ at: "stopPerson", shareId: person.shareId })}
        />
      ),
    }),
    stopPerson: () => ({
      title: t("share.page.stop.question", { name: named }),
      body: person && (
        <StopPersonStep
          person={person}
          people={people}
          onStop={() =>
            void people
              .onStop(person)
              .then((ok) => ok && go(HOME, { keep: true }))
          }
        />
      ),
    }),
  };
  const { title, body } = steps[step.at]();
  const home = step.at === "home";
  return (
    <div
      ref={root}
      className="flex min-h-0 w-full flex-1 flex-col p-2"
      data-share-step={step.at}
      onKeyDown={(event) => {
        // One step back; on the list, the panel's own Esc closes it.
        if (event.key !== "Escape" || home || event.nativeEvent.isComposing)
          return;
        event.preventDefault();
        event.stopPropagation();
        back();
      }}
    >
      <StepHead
        title={title}
        headingRef={heading}
        onBack={home ? undefined : back}
        onClose={onClose}
      />
      <div
        // Drawn anew with each step, which fades in.
        key={key}
        className={`flex min-h-0 flex-1 flex-col overflow-y-auto motion-safe:animate-[beside-fade-in_160ms_ease-out] ${
          home ? "" : "gap-3 px-2 pb-2 pt-1"
        }`}
      >
        {body}
      </div>
    </div>
  );
}

function Home({
  sending,
  people,
  publicCopy,
  download,
  paper,
  spaceName,
  link,
  linkFailed,
  onLinkCopied,
  seenPdf,
  note,
  offered,
  invited,
  onStep,
  onPublicCopied,
}: PageShareStepsProps & {
  offered: { send: boolean; pdf: boolean };
  invited: boolean;
  onStep: (step: Step) => void;
  onPublicCopied: (ok: boolean) => void;
}) {
  const t = exportT();
  const { read } = people;
  const { view } = publicCopy;
  const listing = read.state === "read" ? read.data : null;
  const isLive = view.kind === "live";
  const has = isLive || (listing?.people.length ?? 0) > 0;
  const checking =
    sending.read.state !== "loading" &&
    (read.state === "idle" ||
      read.state === "loading" ||
      view.kind === "checking");
  const old = isLive && offered.send && linkIsOld(view, sending);
  return (
    <>
      <div className="flex flex-col gap-1 px-2 empty:hidden">
        {note}
        <NotSendable sending={sending} />
        {checking && (
          <p className={LINE} role="status">
            {t("share.now.checking")}
          </p>
        )}
        {read.state === "failed" && (
          <ResourceRowError
            compact
            message={t("share.page.unread")}
            onRetry={people.onRetry}
          />
        )}
        {view.kind === "unread" && (
          <ResourceRowError
            compact
            message={t("share.link.unread")}
            onRetry={publicCopy.onRetry}
          />
        )}
        {/* Said whatever the list then says: it may not have been read again. */}
        {invited && people.outcome && (
          <p className={LINE} data-share-invited="">
            {people.outcome.words}
          </p>
        )}
      </div>
      {has && (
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
          {listing && (
            <PeopleRows
              listed={listing.people}
              allowed={listing.allowed}
              truncated={listing.truncated}
              behind={(p) =>
                offered.send && personIsBehind(p, listing.allowed, sending)
              }
              onPress={(shareId) => onStep({ at: "person", shareId })}
            />
          )}
          <Rule />
        </section>
      )}
      {offered.send && (
        <>
          <InviteRow people={people} onStep={onStep} />
          <PublicRow view={view} spaceName={spaceName} onStep={onStep} />
        </>
      )}
      {offered.pdf && (
        <PdfRow
          download={download}
          paper={paper}
          seen={seenPdf}
          sending={sending}
        />
      )}
      <Rule />
      <CopyButton
        text={link}
        label={t("share.team")}
        copiedLabel={t("share.link.copied")}
        icon={LinkIcon}
        variant="light"
        className="justify-start px-2 text-foreground/80"
        onResult={onLinkCopied}
      />
      {linkFailed && (
        <div className="px-2">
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
  listed,
  allowed,
  truncated,
  behind,
  onPress,
}: {
  listed: readonly PagePerson[];
  allowed: boolean;
  truncated: boolean;
  behind: (person: PagePerson) => boolean;
  onPress: (shareId: string) => void;
}) {
  const t = exportT();
  const [all, setAll] = useState(false);
  const shown = all ? listed : listed.slice(0, PEOPLE_LISTED);
  return (
    <>
      {shown.map((p) => {
        const old = behind(p);
        const standing = standingOf(p, allowed);
        return (
          <StepRow
            key={p.shareId}
            row={p.shareId}
            icon={User}
            person
            initials={p.name ? initials(p.name) : undefined}
            title={p.name ?? p.email}
            line={old ? t("share.page.status.behind") : personLine(p, allowed)}
            warns={old || standing === "blocked"}
            onPress={() => onPress(p.shareId)}
          />
        );
      })}
      {listed.length > shown.length && (
        <Button
          size="sm"
          variant="light"
          radius="md"
          className="ms-1"
          onPress={() => setAll(true)}
        >
          {t("share.page.showAll", { n: listed.length })}
        </Button>
      )}
      {all && truncated && (
        <p className={`${LINE} px-2`}>
          {t("share.page.truncated", { n: listed.length })}
        </p>
      )}
    </>
  );
}

function InviteRow({
  people,
  onStep,
}: {
  people: PagePeople;
  onStep: (step: Step) => void;
}) {
  const t = exportT();
  const { read } = people;
  const why =
    read.state === "refused"
      ? t(
          read.why === "noSpace"
            ? "share.page.noSpace"
            : "share.page.notAllowed"
        )
      : read.state === "read" && !read.data.allowed
        ? t("share.person.refused.policy")
        : null;
  if (why)
    return (
      <StillRow
        row="invite"
        icon={UserPlus}
        title={t("share.invite")}
        line={why}
      />
    );
  if (read.state !== "read") return null;
  return (
    <StepRow
      row="invite"
      icon={UserPlus}
      title={t(
        read.data.people.length > 0 ? "share.invite.else" : "share.invite"
      )}
      onPress={() => onStep({ at: "invite" })}
    />
  );
}

/** No link is live: the step that makes one, or who can. */
function PublicRow({
  view,
  spaceName,
  onStep,
}: {
  view: PublicCopy["view"];
  spaceName: string | null;
  onStep: (step: Step) => void;
}) {
  const t = exportT();
  const why =
    view.kind === "refused"
      ? t(REFUSED_WORDS[view.reason])
      : view.kind === "policyOff" && !view.canAllow
        ? linksOffWords(spaceName, view.askWho)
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

/** The PDF, made from its row: being made, ready to open, or why there is none. */
function PdfRow({
  download,
  paper,
  seen,
  sending,
}: {
  download: DocumentDownload;
  paper: PageSettings | undefined;
  seen: PdfExportReceipt | null;
  sending: PageSending;
}) {
  const t = exportT();
  const { state, receipt } = download;
  // Only when the PDF is not the page as it is on screen: said before it is
  // made, and still there once it is.
  const { read } = sending;
  const release = read.state === "read" ? publicVersion(read.data) : null;
  const differs =
    release?.kind === "release" && release.older
      ? t("share.pdf.release")
      : read.state === "read" && read.runsScripts
        ? t("share.pdf.scripts")
        : undefined;
  if (state.running) {
    return (
      <div
        className="flex min-h-12 items-center gap-3 px-2 py-1.5"
        role="status"
        data-share-still="pdf"
      >
        <span className="grid h-8 w-8 shrink-0 place-items-center">
          <Spinner size="sm" color="current" aria-hidden />
        </span>
        <span className="type-body text-foreground">{t("share.running")}</span>
      </div>
    );
  }
  if (receipt && receipt.kind !== "failed" && receipt !== seen) {
    const ready = receipt.kind === "ready";
    return (
      <StillRow
        row="pdf"
        icon={Check}
        live={ready}
        title={t(ready ? "export.done" : "export.sent")}
        line={differs}
        beside={
          <Button
            as={Link}
            href={
              ready
                ? (objectPage("entity", receipt.fileEntityId) ?? "#")
                : navHref(
                    "review",
                    receipt.proposalId
                      ? { focus: receipt.proposalId }
                      : undefined
                  )
            }
            size="sm"
            variant="flat"
            radius="md"
            aria-label={
              ready
                ? t("export.done.aria", { title: receipt.title })
                : t("export.sent.aria")
            }
          >
            {t("share.open")}
          </Button>
        }
      />
    );
  }
  const pdf = state.items.find((i) => i.key === "pdf");
  const why = state.unavailable ?? (pdf?.disabled ? pdf.description : null);
  if (why) {
    return (
      <StillRow
        row="pdf"
        icon={Download}
        title={t("share.pdf")}
        // Still being asked: the row is there, and says nothing yet.
        line={why === "download.pdf.checking" ? undefined : t(why)}
      />
    );
  }
  return (
    <StepRow
      row="pdf"
      icon={Download}
      title={t("share.pdf")}
      line={differs}
      leads={false}
      onPress={() => download.makePdf(paper)}
    />
  );
}
