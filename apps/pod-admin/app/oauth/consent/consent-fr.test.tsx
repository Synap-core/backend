/**
 * The consent for a French reader: its catalogs agree, the Synap-app
 * consent and its notices hold none of the English source, and the words the
 * access model builds (where it reaches, what it decides) are French too.
 */
import type { ComponentProps, ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { Card } from "@heroui/react";
import {
  catalogProblems,
  setAmbientCatalogLocale,
} from "@synap-core/types/i18n";
import { OAUTH_SCOPE_LABELS } from "@synap-core/types/vocabulary";
import { permissionLabelNamed } from "@synap-core/types/grants";

vi.mock("../../../lib/trpc", () => ({
  trpc: {
    users: { me: { useQuery: () => ({ data: undefined }) } },
    workspaces: {
      ensureTemplate: {
        useMutation: () => ({ mutate: () => {}, isPending: false }),
      },
    },
  },
}));

import { ReaderLocaleScope } from "../../../lib/i18n/locale-provider";
import {
  AppConsent,
  FirstPartyConsent,
  PodApprovedNotice,
  PodCredentialNotice,
  ReconfirmingNotice,
} from "./ConsentForm";
import {
  decideLine,
  groupByObject,
  invalidRequestHint,
  levelControlLabel,
  placeReachNote,
  podWideNote,
} from "./consent-model";
import { en, fr, scopeWords, setPodKindNames } from "./copy";
import { CanChoices, InChoices, WriteChoices } from "./AccessChoices";
import {
  canRows,
  draftBlockedReason,
  firstDraft,
  offerOf,
} from "./consent-access";
import { actsAsNote, refusalWords, signInWords } from "./server-words";

/** Does `text` hold `word` as whole words (not inside a longer French word)? */
function holdsWords(text: string, word: string): boolean {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^\\p{L}])${escaped}([^\\p{L}]|$)`, "u").test(text);
}

afterEach(() => {
  setAmbientCatalogLocale("en");
  setPodKindNames(undefined);
});

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

const base = {
  name: "Synap Desktop",
  redirectHost: "127.0.0.1:53111",
  busy: false,
  step: { kind: "idle" } as const,
  onDecide: () => {},
};

const inFrench = (...els: ReactElement[]) =>
  text(
    renderToStaticMarkup(
      <ReaderLocaleScope readerLocale="fr">
        <Card>{els}</Card>
      </ReaderLocaleScope>
    )
  );

/** English source strings (no placeholder) that French does not share. */
const englishOnly = () =>
  Object.entries(en)
    .filter(
      ([key, value]) =>
        value.length >= 8 &&
        !value.includes("{") &&
        fr[key as keyof typeof fr] !== value
    )
    .map(([, value]) => value);

describe("consent catalogs", () => {
  it("translate every English key, with the same arguments", () => {
    expect(catalogProblems({ en, fr })).toEqual([]);
  });

  it("the English scope words are the shared vocabulary's", () => {
    expect(en["scope.mcp.read"]).toBe(OAUTH_SCOPE_LABELS["mcp.read"]);
    expect(en["scope.mcp.write"]).toBe(OAUTH_SCOPE_LABELS["mcp.write"]);
  });

  it("never says pod in French", () => {
    expect(Object.values(fr).join("\n")).not.toMatch(/\bpods?\b/i);
  });
});

describe("the consent in French", () => {
  it("a Synap app's sign-in and its notices hold no English source", () => {
    const out = inFrench(
      <FirstPartyConsent {...base} onComputer reconfirm={false} />,
      <FirstPartyConsent {...base} onComputer={false} reconfirm />,
      <ReconfirmingNotice />,
      <PodCredentialNotice name="Synap Desktop" onContinue={() => {}} />,
      <PodApprovedNotice name="Menteo" />
    );
    expect(out).toContain("Synap Desktop agira comme vous.");
    expect(out).toContain("Cet ordinateur");
    expect(out).toContain(fr["act.confirm"]);
    for (const word of englishOnly()) expect(holdsWords(out, word)).toBe(false);
    expect(out).not.toMatch(/\b(Allow|Decline|Cancel|Sign in|act as you)\b/);
  });

  it("the access model's own sentences are French", () => {
    setAmbientCatalogLocale("fr");
    const rows = groupByObject(
      [
        { permission: "proposal.approve", workspaces: [] },
        { permission: "proposal.read", workspaces: [] },
        { permission: "*", workspaces: [] },
      ],
      "person"
    );
    const said = [
      ...(["spaces", "pod", "podPlace", "unbounded", "projects"] as const).map(
        placeReachNote
      ),
      invalidRequestHint("synap-desktop"),
      invalidRequestHint("dcr_x"),
      invalidRequestHint("https://app.example/client.json"),
      ...rows.flatMap((row) => [
        row.label,
        decideLine(row),
        levelControlLabel(row),
        podWideNote(row),
      ]),
      scopeWords("mcp.read"),
      scopeWords("mcp.write"),
    ].join("\n");
    for (const word of englishOnly())
      expect(holdsWords(said, word)).toBe(false);
    expect(said).not.toMatch(/\b(as you|Everything|Full access|sent to you)\b/);
    expect(scopeWords("vault.redeem")).toBe("vault.redeem");
  });
});

/** Menteo: a pod app reading and editing the pod's own kinds, in one space. */
const MENTEO_KINDS = [
  "person",
  "company",
  "event",
  "estimate",
  "invoice",
  "engagement",
  "note",
  "file",
  "snippet",
  "task",
  "decision",
];
const MENTEO_SPACE = {
  workspaceId: "w-menteo",
  workspaceName: "Menteo",
  templateSlug: null,
};
const MENTEO_PERMISSIONS = [
  ...MENTEO_KINDS.map((k) => `entity.${k}.read`),
  "document.read",
  "facet.read",
  "entity.read",
  "relation.read",
  "session.read",
  "session.update",
  "playbook.read",
  "tool.read",
  "chat.stream",
  "channel.read",
  "proposal.read",
  "proposal.approve_ordinary",
];
/** What the pod names the kinds it defined (its own words). */
const MENTEO_NAMES = {
  estimate: "Devis",
  invoice: "Factures",
  engagement: "Missions",
  snippet: "Extraits",
};
const MENTEO = {
  verified: false,
  domain: "menteo.example",
  actsAs: {
    kind: "person" as const,
    note: "What you do in Menteo is saved as you, right away.",
    facts: { trusted: false, canApprove: false, canDelete: false },
  },
  kindNames: MENTEO_NAMES,
  homepage: null,
  approved: [],
  podWideKinds: [],
  ignoredScopes: [],
  ask: null,
  podWide: [],
  templates: [],
  permissions: MENTEO_PERMISSIONS.map((permission) => ({
    permission,
    workspaces: [MENTEO_SPACE],
    reason: null,
  })),
} as unknown as ComponentProps<typeof AppConsent>["app"];

/** English words a French screen never holds (the verbs and nouns of the list). */
const ENGLISH_WORDS =
  /\b(Read|Create|Edit|Delete|Allow|Decline|Everything|Estimates|Invoices|Engagements|Snippets|People|Companies|Tasks|Decisions|Sessions|Playbooks|Tools|Channels|Relations|saved as you|It can|waiting for your review)\b/;

describe("Menteo's consent in French", () => {
  it("shows the whole list with no English", () => {
    setAmbientCatalogLocale("fr");
    setPodKindNames(MENTEO_NAMES);
    const offer = offerOf(MENTEO);
    const rows = canRows(offer, "person");
    const draft = firstDraft(offer);
    const out = inFrench(
      <AppConsent
        app={MENTEO}
        appName="menteo.example"
        registeredAt={new Date("2026-10-01T00:00:00Z")}
        redirectHost="menteo.example"
        draft={draft}
        onDraft={() => {}}
        onSpaceCreated={() => {}}
        busy={false}
        step={{ kind: "idle" }}
        blockedReason={draftBlockedReason(draft, offer, rows)}
        onDecide={() => {}}
      />,
      <CanChoices
        rows={rows}
        draft={draft}
        actsAs="person"
        appName="menteo.example"
        podWideKinds={[]}
        onChange={() => {}}
      />,
      <InChoices rows={rows} offer={offer} draft={draft} onChange={() => {}} />,
      <WriteChoices offer={offer} draft={draft} onChange={() => {}} />
    );
    expect(out).toContain("Devis");
    expect(out).not.toMatch(ENGLISH_WORDS);
    expect(out).not.toContain("What you do in Menteo");
  });

  it("every permission it asks for reads as French words", () => {
    setAmbientCatalogLocale("fr");
    setPodKindNames(MENTEO_NAMES);
    const said = MENTEO_PERMISSIONS.map((p) =>
      permissionLabelNamed(p, MENTEO_NAMES)
    );
    expect(said.join("\n")).not.toMatch(ENGLISH_WORDS);
    expect(said).toContain("Lire les devis");
    expect(said).toContain("Lire les tâches");
    expect(said).toContain("Lire les rôles");
  });
});

describe("what the pod API composes, in French", () => {
  const signIn = {
    appName: "DevPlane",
    registeredBy: "a member of this pod",
    fingerprint: "f",
    headline: "Reads everything.",
    spaces: [
      {
        workspaceId: "w1",
        name: "Sales",
        can: "Create People",
        permissions: ["entity.person.create"],
      },
    ],
    cannot: "It cannot delete.",
    note: "What you do in DevPlane is saved as you.",
    expiresInDays: 30,
    facts: {
      requests: [
        { permission: "entity.person.create", workspaceId: "w1" },
        { permission: "entity.decision.read", workspaceId: null, scope: "pod" },
      ],
      names: { w1: "Sales" },
      registeredByName: null,
      canDelete: false,
      canApprove: false,
      podWide: true,
    },
  } as unknown as Parameters<typeof signInWords>[0];

  it("an app sign-in is built from its facts", () => {
    setAmbientCatalogLocale("fr");
    const said = signInWords(signIn);
    expect(said.registeredBy).toBe("un membre de cet espace");
    expect(said.note).toContain("30 jours");
    expect(said.cannot).toContain("supprimer");
    expect(said.spaces[0]?.can).toBe("Créer des personnes");
    expect(
      [said.headline, said.cannot, said.note, said.spaces[0]?.can].join(" ")
    ).not.toMatch(ENGLISH_WORDS);
  });

  it("English and an answer with no facts keep the server's sentences", () => {
    expect(signInWords(signIn).headline).toBe("Reads everything.");
    setAmbientCatalogLocale("fr");
    const old = { ...signIn, facts: undefined } as never;
    expect(signInWords(old).note).toBe(signIn.note);
  });

  it("what an app acts as, and a refusal, are French", () => {
    setAmbientCatalogLocale("fr");
    const note = actsAsNote(MENTEO.actsAs, "Menteo");
    expect(note).toContain("Ce que vous faites dans Menteo");
    expect(note).toContain("approuver des modifications");
    expect(
      refusalWords(
        { data: { reasonCode: "app_not_approved" } },
        "menteo.example",
        "English server sentence"
      )
    ).toContain("menteo.example");
    expect(refusalWords({ data: {} }, null, "English server sentence")).toBe(
      "English server sentence"
    );
  });
});
