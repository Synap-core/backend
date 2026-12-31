"use client";

/**
 * Why this person may not decide a request, said where its buttons would be
 * (the bar, a failed approval, a process step's gate, a list row held out of
 * Approve all, the toast that offers Resume). ONE wording: {@link whyNotDecide}.
 *
 * The verdict and its reason are the pod's (`viewerCanReview`,
 * `viewerCanReviewReason`: the ladder the approve door runs). For a person,
 * Reject runs the same ladder, so one verdict stands for both verbs.
 *
 * It says who can decide only when that is true for certain: the pod named
 * the role, and the person's own list of spaces names the space. A reason it
 * does not know, or a space it cannot name, reads the neutral sentence, never
 * a guess, and never a person's name.
 */
import { Lock } from "lucide-react";
import Link from "next/link";
import { consolePath } from "@synap-core/types/console";
import { trpc } from "../../../lib/trpc";
import {
  ambientCatalogLocale,
  createT,
  type TFunction,
} from "@synap-core/types/i18n";
import { REQUEST_CATALOGS, type en } from "./copy";

/**
 * The person's language, read from the ambient locale and not from `useT`:
 * a toast is drawn outside the console's language provider
 * (`app/providers.tsx`), where `useT` always answers English.
 */
export const cannotDecideT = (): TFunction<typeof en> =>
  createT(ambientCatalogLocale(), REQUEST_CATALOGS);

/** What the sentence reads of a request, as `proposals.get` / `list` send it. */
export interface UndecidableRequest {
  viewerCanReview?: boolean | null;
  viewerCanReviewReason?: string | null;
  /** The pod lets this reader refuse it while Approve is not theirs. */
  viewerCanRefuse?: boolean | null;
  workspaceId?: string | null;
  proposalType?: string | null;
  targetType?: string | null;
  /** The session it was filed in, if any. */
  sessionId?: string | null;
}

/**
 * The pod said no. An absent verdict is not a no: the buttons stay, and the
 * pod answers.
 */
export function cannotDecide(p: { viewerCanReview?: boolean | null }): boolean {
  return p.viewerCanReview === false;
}

/**
 * Approve is not theirs, Refuse is (the pod's `viewerCanRefuse`: a pod admin
 * and a request nobody is left to decide): the sentence, then Refuse alone.
 */
export function mayOnlyRefuse(p: {
  viewerCanReview?: boolean | null;
  viewerCanRefuse?: boolean | null;
}): boolean {
  return p.viewerCanReview === false && p.viewerCanRefuse === true;
}

/**
 * Requests that may land on the whole pod whatever space they name (an
 * install, a template, a catalog addition): the pod says "requires admin" for
 * them too, but an admin of that space may be refused. Mirrors what the
 * install rung reads (`proposalInstallsPackage`), wider, so it never says
 * "an admin of <space>" of one that a pod admin alone decides.
 */
function mayLandPodWide(p: UndecidableRequest): boolean {
  return (
    p.proposalType === "capability.install" ||
    p.targetType === "workspace" ||
    p.targetType === "installation" ||
    p.targetType === "capability"
  );
}

/**
 * Filed in a session, or about one: the pod first asks whether the person may
 * read it, whatever their role. A space's admin outside it is refused too, so
 * the role alone is never promised.
 */
function belongsToSession(p: UndecidableRequest): boolean {
  return (
    Boolean(p.sessionId) ||
    p.targetType === "focus_session" ||
    p.targetType === "session"
  );
}

export function whyNotDecide(
  p: UndecidableRequest,
  spaceName: string | null,
  t: TFunction<typeof en>
): string {
  const reason = p.viewerCanReviewReason ?? "";
  if (reason === "refuse-only") return t("cannotDecide.refuseOnly");
  if (reason === "session-only") return t("cannotDecide.session");
  // Neither names who can: the pod does not say it, and a guess would be one.
  if (reason === "record-only") return t("cannotDecide.record");
  if (reason === "not-shown") return t("cannotDecide.notShown");
  if (spaceName && !mayLandPodWide(p)) {
    const inSession = belongsToSession(p);
    if (reason === "not-authorized: requires admin")
      return t(
        inSession ? "cannotDecide.adminInSession" : "cannotDecide.admin",
        { space: spaceName }
      );
    if (reason === "not-authorized: requires editor")
      return t(
        inSession ? "cannotDecide.editorInSession" : "cannotDecide.editor",
        { space: spaceName }
      );
  }
  return t("cannotDecide.unknown");
}

/** Stands in for the space's name to find where the sentence places it. */
const SPACE_MARK = "\uE000";

/** The sentence as text, for a row's note. Mounted only for a refused request. */
export function CannotDecideText({
  request,
  linkSpace = false,
}: {
  request: UndecidableRequest;
  /** Draw the space's name as a link to it (the bar; a row's note stays text). */
  linkSpace?: boolean;
}) {
  const t = cannotDecideT();
  // The person's own spaces: a space they do not hold is never named.
  const spaces = trpc.workspaces.list.useQuery(undefined, {
    staleTime: 60_000,
    enabled: Boolean(request.workspaceId),
  });
  const space = request.workspaceId
    ? spaces.data?.find((s) => s.id === request.workspaceId)
    : undefined;
  const sentence = whyNotDecide(request, space?.name ?? null, t);
  const href = space ? consolePath({ page: "space", id: space.id }) : null;
  // The link goes where the catalog put {space}, never on the first word that
  // happens to read like the space's name.
  const parts =
    space && linkSpace && href
      ? whyNotDecide(request, SPACE_MARK, t).split(SPACE_MARK)
      : [];
  if (!space || !href || parts.length !== 2) return <>{sentence}</>;
  return (
    <>
      {parts[0]}
      <Link
        href={href}
        className="underline underline-offset-2 hover:text-foreground"
      >
        {space.name}
      </Link>
      {parts[1]}
    </>
  );
}

/** The sentence in place of the buttons. */
export function CannotDecide({ request }: { request: UndecidableRequest }) {
  return (
    <p
      data-cannot-decide=""
      className="flex items-start gap-2 type-caption leading-relaxed text-foreground/80"
    >
      <Lock
        aria-hidden
        className="mt-0.5 h-4 w-4 shrink-0 text-foreground/55"
      />
      <span>
        <CannotDecideText request={request} linkSpace />
      </span>
    </p>
  );
}
