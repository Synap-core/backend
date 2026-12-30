/**
 * The consent's sentences that the pod API composes (an app sign-in's
 * headline, its "cannot" and "note", what an app's token acts as, a refusal),
 * said in the reader's language from the FACTS the answer carries beside each
 * string (`facts`, `reasonCode`).
 *
 * English reads the server's own sentence, unchanged. Another language builds
 * the sentence in the page's catalog from the facts; an answer without facts
 * (an older pod) keeps the server's string, so nothing is ever blank.
 */
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "@synap-core/api-types";
import { ambientCatalogLocale } from "@synap-core/types/i18n";
import { permissionLabelNamed } from "@synap-core/types/grants";
import { consentT } from "./copy";

type Context =
  inferRouterOutputs<AppRouter>["apiKeys"]["getOAuthConsentContext"];
export type AppSignIn = NonNullable<Context["appSignIn"]>;
type ActsAs = NonNullable<Context["app"]>["actsAs"];

const speaksEnglish = () => ambientCatalogLocale() === "en";

/** "a", "a or b", "a, b or c", in the reader's language. */
function orList(words: readonly string[]): string {
  return new Intl.ListFormat(speaksEnglish() ? "en-GB" : "fr", {
    style: "long",
    type: "disjunction",
  }).format(words);
}

type SignInFacts = NonNullable<AppSignIn["facts"]>;
type ActsAsFacts = Extract<ActsAs, { kind: "person" }>["facts"];

/**
 * Where each fact of an app sign-in is said in French. A fact the server
 * declares that is not listed fails the typecheck, and the test mutates each
 * one to see its sentence move: a fact added only to the server's sentence
 * can never be silently absent from the French.
 */
export const SIGN_IN_FACTS_SAID: Record<keyof SignInFacts, string> = {
  requests: "headline and the lines under it: what it may do, and where",
  names: "the place names in the headline and the lines",
  kindNames: "the names of the kinds in the lines",
  registeredByName: "who registered it",
  canDelete: "what it cannot do",
  canApprove: "what it cannot do",
  podWide: "what it cannot do, and the line for the whole account",
};

/** Where each fact of what an app acts as is said in French. */
export const ACTS_AS_FACTS_SAID: Record<keyof ActsAsFacts, string> = {
  trusted: "the sentence about approving with a tap",
  canApprove: "what it cannot do, and whether approving is included",
  canDelete: "what it cannot do",
  asksOrdinaryApproval:
    "the sentence about approving with a tap, if it is turned on",
};

/** An app sign-in, worded for the reader. */
export function signInWords(signIn: AppSignIn): {
  headline: string;
  cannot: string;
  note: string;
  registeredBy: string;
  spaces: Array<{ workspaceId: string; name: string; can: string }>;
} {
  const facts = signIn.facts;
  if (speaksEnglish() || !facts) {
    return {
      headline: signIn.headline,
      cannot: signIn.cannot,
      note: signIn.note,
      registeredBy: signIn.registeredBy,
      spaces: signIn.spaces,
    };
  }
  const t = consentT();
  const list = orList([
    ...(facts.canDelete ? [] : [t("signIn.cannot.delete")]),
    t("signIn.cannot.keys"),
    t(
      facts.canApprove
        ? "signIn.cannot.approveOutside"
        : "signIn.cannot.approve"
    ),
    t(facts.podWide ? "signIn.cannot.seeMore" : "signIn.cannot.see"),
  ]);
  const labels = (permissions: readonly string[]) =>
    [...new Set(permissions)]
      .map((p) => permissionLabelNamed(p, facts.kindNames))
      .join(" ; ");
  const spaces = signIn.spaces.map((space) => ({
    workspaceId: space.workspaceId,
    name: space.name,
    can:
      space.permissions && space.permissions.length > 0
        ? labels(space.permissions)
        : space.can,
  }));
  // What it reaches outside any one space: the whole account.
  const wholeAccount = facts.requests
    .filter((r) => r.workspaceId === null)
    .map((r) => r.permission);
  if (wholeAccount.length > 0) {
    spaces.push({
      workspaceId: "account",
      name: t("signIn.wholeAccount"),
      can: labels(wholeAccount),
    });
  }
  const where = new Intl.ListFormat("fr", {
    style: "long",
    type: "conjunction",
  }).format([
    ...signIn.spaces.map((space) =>
      t("signIn.place", { name: facts.names[space.workspaceId] ?? space.name })
    ),
    ...(wholeAccount.length > 0 ? [t("signIn.placeWhole")] : []),
  ]);
  return {
    headline: t("signIn.headline", { where }),
    cannot: t("signIn.cannot", { list }),
    note: t("signIn.note", {
      name: signIn.appName,
      days: signIn.expiresInDays,
    }),
    registeredBy: facts.registeredByName ?? t("signIn.registeredByMember"),
    spaces,
  };
}

/** Who an app's token acts as, worded for the reader. */
export function actsAsNote(actsAs: ActsAs, appName: string): string {
  if (speaksEnglish() || actsAs.kind !== "person" || !actsAs.facts) {
    return actsAs.note;
  }
  const t = consentT();
  const { trusted, canApprove, canDelete } = actsAs.facts;
  const asksOrdinaryApproval = actsAs.facts.asksOrdinaryApproval;
  const cannot = t("actsAs.cannot", {
    list: orList([
      ...(canApprove || trusted ? [] : [t("actsAs.cannot.approve")]),
      ...(canDelete ? [] : [t("actsAs.cannot.delete")]),
      t("actsAs.cannot.keys"),
    ]),
  });
  return trusted
    ? t(
        asksOrdinaryApproval ? "actsAs.noteTrustedAsks" : "actsAs.noteTrusted",
        {
          name: appName,
          cannot,
          deleting: canDelete ? "" : t("actsAs.deleting"),
        }
      )
    : t("actsAs.note", {
        name: appName,
        approving: canApprove ? t("actsAs.approving") : "",
        cannot: asksOrdinaryApproval
          ? `${cannot} ${t("actsAs.noteUntrustedAsks", { name: appName })}`
          : cannot,
      });
}

const REFUSALS = [
  "approval_changed",
  "connection_ended",
  "nothing_declared",
  "pod_unconfigured",
  "client_id_missing",
  "unknown_client",
  "app_cannot_sign_in",
  "unverified_apps_off",
  "app_not_approved",
  "app_description_unreadable",
  "redirect_uri_missing",
  "redirect_uri_mismatch",
  "no_shared_space",
  "no_pod_access",
  "nothing_to_give",
  "grant_changed",
  "app_not_for_you",
] as const;

/**
 * A refusal of the request, in the reader's words: the catalog's sentence
 * for the `reasonCode` the answer names, else the server's own `fallback`.
 * `app` is what to call the app (its domain), when the page knows it.
 */
export function refusalWords(
  err: unknown,
  app: string | null,
  fallback: string | undefined
): string | undefined {
  const code = (err as { data?: { reasonCode?: unknown } } | null)?.data
    ?.reasonCode;
  const known = REFUSALS.find((r) => r === code);
  if (!known || speaksEnglish()) return fallback;
  const t = consentT();
  const name = app ?? t("refusal.thisApp");
  switch (known) {
    case "unverified_apps_off":
      return t("refusal.unverified_apps_off", { app: name });
    case "app_not_approved":
      return t("refusal.app_not_approved", { app: name });
    case "no_shared_space":
      return t("refusal.no_shared_space", { app: name });
    case "no_pod_access":
      return t("refusal.no_pod_access", { app: name });
    case "approval_changed":
      return t("refusal.approval_changed", { app: name });
    case "connection_ended":
      return t("refusal.connection_ended", { app: name });
    case "nothing_declared":
      return t("refusal.nothing_declared");
    case "grant_changed":
      return t("refusal.grant_changed", { app: name });
    case "app_not_for_you":
      return t("refusal.app_not_for_you", { app: name });
    case "pod_unconfigured":
      return t("refusal.pod_unconfigured");
    case "client_id_missing":
      return t("refusal.client_id_missing");
    case "unknown_client":
      return t("refusal.unknown_client");
    case "app_cannot_sign_in":
      return t("refusal.app_cannot_sign_in");
    case "app_description_unreadable":
      return t("refusal.app_description_unreadable");
    case "redirect_uri_missing":
      return t("refusal.redirect_uri_missing");
    case "redirect_uri_mismatch":
      return t("refusal.redirect_uri_mismatch");
    case "nothing_to_give":
      return t("refusal.nothing_to_give");
  }
}
