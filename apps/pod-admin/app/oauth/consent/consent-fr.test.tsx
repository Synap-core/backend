/**
 * The consent for a French reader: its catalogs agree, the Synap-app
 * consent and its notices hold none of the English source, and the words the
 * access model builds (where it reaches, what it decides) are French too.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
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
import {
  ACTS_AS_FACTS_SAID,
  SIGN_IN_FACTS_SAID,
  actsAsNote,
  refusalWords,
  signInWords,
} from "./server-words";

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
    expect(out).toContain("Synap Desktop agira en votre nom.");
    expect(out).toContain("Cet ordinateur");
    expect(out).toContain(fr["act.confirm"]);
    for (const word of englishOnly()) expect(holdsWords(out, word)).toBe(false);
    expect(out).not.toMatch(
      /\b(Allow|Decline|Cancel|Sign in|act as you|comme vous)\b/
    );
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
  "entity.recette.read",
];
/** What the pod names a kind a person defined (the vocabulary has no noun). */
const MENTEO_NAMES = { recette: "Recettes de la maison" };
const MENTEO = {
  verified: false,
  domain: "menteo.example",
  actsAs: {
    kind: "person" as const,
    note: "What you do in Menteo is saved as you, right away.",
    facts: {
      trusted: false,
      canApprove: false,
      canDelete: false,
      asksOrdinaryApproval: false,
    },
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
    expect(out).toContain("« Recettes de la maison »");
    expect(out).not.toMatch(ENGLISH_WORDS);
    expect(out).not.toContain("What you do in Menteo");
    // The whole screen, for a person to read (printed in the run's log).
    console.log(
      "MENTEO_FR_BEGIN\n" +
        renderToStaticMarkup(
          <ReaderLocaleScope readerLocale="fr">
            <Card>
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
              />
              <CanChoices
                rows={rows}
                draft={draft}
                actsAs="person"
                appName="menteo.example"
                podWideKinds={[]}
                onChange={() => {}}
              />
            </Card>
          </ReaderLocaleScope>
        )
          .replace(/<\/(p|div|li|span|h\d|button|label|a)>/g, "\n")
          .replace(/<[^>]+>/g, "")
          .replace(/&#x27;/g, "'")
          .replace(/\n\s*\n+/g, "\n") +
        "\nMENTEO_FR_END"
    );
  });

  it("a trusted Menteo that asks for the ordinary approval: off, then on, in both languages", () => {
    setPodKindNames(MENTEO_NAMES);
    const trusted = {
      ...MENTEO,
      actsAs: {
        ...MENTEO.actsAs,
        facts: {
          trusted: true,
          canApprove: false,
          canDelete: false,
          asksOrdinaryApproval: true,
        },
      },
    } as unknown as typeof MENTEO;
    const offer = offerOf(trusted);
    const rows = canRows(offer, "person");
    const draft = firstDraft(offer);
    const view = (locale: "fr" | "en", d: typeof draft) => {
      setAmbientCatalogLocale(locale);
      return text(
        renderToStaticMarkup(
          <ReaderLocaleScope readerLocale={locale}>
            <Card>
              <AppConsent
                app={trusted}
                appName="menteo.example"
                registeredAt={new Date("2026-10-01T00:00:00Z")}
                redirectHost="menteo.example"
                draft={d}
                onDraft={() => {}}
                onSpaceCreated={() => {}}
                busy={false}
                step={{ kind: "idle" }}
                blockedReason={null}
                onDecide={() => {}}
              />
              <CanChoices
                rows={rows}
                draft={d}
                actsAs="person"
                appName="menteo.example"
                podWideKinds={[]}
                onChange={() => {}}
              />
            </Card>
          </ReaderLocaleScope>
        )
      );
    };
    const on = new Set(draft.permissions);
    on.add("proposal.approve_ordinary");
    const turnedOn = { ...draft, permissions: on };

    // French: off = "désactivé (demandé), à activer si vous le voulez", the
    // row keeps its name, and the switch's own sentence is whole.
    const fOff = view("fr", draft);
    expect(fOff).toContain("désactivé (demandé), à activer si vous le voulez");
    expect(fOff).toContain("Décider à votre place");
    expect(fOff.slice(Math.max(0, fOff.search(ENGLISH_WORDS) - 50), fOff.search(ENGLISH_WORDS) + 50)).toBe(fOff.search(ENGLISH_WORDS) < 0 ? fOff.slice(Math.max(0, fOff.search(ENGLISH_WORDS) - 50), fOff.search(ENGLISH_WORDS) + 50) : "");
    expect(fOff).not.toMatch(/Approve|ordinary/i);
    const fOn = view("fr", turnedOn);
    expect(fOn).not.toContain("à activer si vous le voulez");
    expect(fOn.slice(Math.max(0, fOn.search(ENGLISH_WORDS) - 50), fOn.search(ENGLISH_WORDS) + 50)).toBe(fOn.search(ENGLISH_WORDS) < 0 ? fOn.slice(Math.max(0, fOn.search(ENGLISH_WORDS) - 50), fOn.search(ENGLISH_WORDS) + 50) : "");
    expect(fOn).not.toMatch(/Approve|ordinary/i);

    // English: the same switch, whole, never "Approve ordinary a change…".
    const eOff = view("en", draft);
    expect(eOff).toContain("off (it asked)");
    expect(eOff).not.toMatch(/Approve ordinary|approve_ordinary/i);
    expect(eOff).toContain(
      "Approve everyday changes and start playbooks with a tap in the app (never sending, deleting or sharing)"
    );
    const eOn = view("en", turnedOn);
    expect(eOn).not.toContain("off (it asked)");
    expect(eOn).not.toMatch(/Approve ordinary/i);
  });

  it("the decision line of the switch is its own sentence", () => {
    const row = {
      key: "decisions",
      label: "",
      kind: null,
      decisions: true,
      levels: [],
      members: [],
      permissions: [{ permission: "proposal.approve_ordinary" }],
    } as unknown as Parameters<typeof decideLine>[0];
    setAmbientCatalogLocale("fr");
    expect(decideLine(row, "person")).toBe(
      "Approuver les modifications courantes et lancer des processus d’un geste dans l’application (jamais d’envoi, de suppression ni de partage)"
    );
    setAmbientCatalogLocale("en");
    expect(decideLine(row, "person")).toBe(
      "Approve everyday changes and start playbooks with a tap in the app (never sending, deleting or sharing)"
    );
  });

  it("an app that does not ask for it reads as before; an untrusted one says when it takes effect", () => {
    setAmbientCatalogLocale("fr");
    const person = MENTEO.actsAs as unknown as Parameters<typeof actsAsNote>[0];
    const f = (o: object) =>
      actsAsNote(
        {
          ...person,
          facts: {
            trusted: false,
            canApprove: false,
            canDelete: false,
            asksOrdinaryApproval: false,
            ...o,
          },
        } as never,
        "Menteo"
      );
    const asked = f({ trusted: true, asksOrdinaryApproval: true });
    expect(asked).toContain("Envoyer, supprimer, partager ou payer");
    expect(
      f({ trusted: true, asksOrdinaryApproval: true, canDelete: true })
    ).toContain("Envoyer, partager ou payer");
    expect(
      f({ trusted: true, asksOrdinaryApproval: true, canDelete: true })
    ).not.toContain("supprimer, partager");
    expect(f({ trusted: true })).toContain(
      "l’application elle-même ne peut jamais approuver"
    );
    expect(f({ asksOrdinaryApproval: true })).toContain(
      "ne prend effet que lorsque l’administrateur du compte a approuvé Menteo"
    );
    expect(f({})).not.toContain("ne prend effet");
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
    expect(said).toContain("Lire les « Recettes de la maison »");
    expect(said).toContain("Lire les extraits");
    expect(said).toContain("Lire les missions");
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
    expect(said.registeredBy).toBe("un membre du compte");
    expect(said.headline).toBe(
      "Elle agira en votre nom dans Sales et dans tout le compte."
    );
    expect(said.spaces.map((s) => s.name)).toEqual(["Sales", "Tout le compte"]);
    expect(said.spaces[1]?.can).toBe("Lire les décisions");
    expect(said.note).toContain("30 jours");
    expect(said.cannot).toContain("supprimer");
    expect(said.spaces[0]?.can).toBe("Créer des personnes");
    expect(
      [said.headline, said.cannot, said.note, said.spaces[0]?.can].join(" ")
    ).not.toMatch(ENGLISH_WORDS);
    expect(JSON.stringify(said)).not.toMatch(/\bpod\b/i);
    expect(JSON.stringify(said)).not.toMatch(/"Voit |, approuve /);
  });

  it("English and an answer with no facts keep the server's sentences", () => {
    expect(signInWords(signIn).headline).toBe("Reads everything.");
    setAmbientCatalogLocale("fr");
    const old = { ...signIn, facts: undefined } as never;
    expect(signInWords(old).note).toBe(signIn.note);
  });

  it("every fact the server declares moves the French sentence", () => {
    setAmbientCatalogLocale("fr");
    const facts = signIn.facts!;
    // One mutation per declared fact, exhaustively typed: a new fact with no
    // entry here (and none in SIGN_IN_FACTS_SAID) fails the typecheck.
    const change: Record<
      keyof typeof SIGN_IN_FACTS_SAID,
      (f: typeof facts) => typeof facts
    > = {
      requests: (f) => ({
        ...f,
        requests: [
          ...f.requests,
          { permission: "entity.task.update", workspaceId: null, scope: "pod" },
        ],
      }),
      names: (f) => ({ ...f, names: { w1: "Marketing" } }),
      kindNames: (f) => ({
        ...f,
        requests: [
          ...f.requests,
          {
            permission: "entity.recette.read",
            workspaceId: null,
            scope: "pod",
          },
        ],
        kindNames: { recette: "Recettes" },
      }),
      registeredByName: (f) => ({ ...f, registeredByName: "Ada" }),
      canDelete: (f) => ({ ...f, canDelete: !f.canDelete }),
      canApprove: (f) => ({ ...f, canApprove: !f.canApprove }),
      podWide: (f) => ({ ...f, podWide: !f.podWide }),
    };
    const said = (f: typeof facts) =>
      JSON.stringify(signInWords({ ...signIn, facts: f }));
    for (const key of Object.keys(change) as Array<keyof typeof change>) {
      expect(said(change[key](facts)), key).not.toBe(said(facts));
    }
    expect(Object.keys(change).sort()).toEqual(
      Object.keys(SIGN_IN_FACTS_SAID).sort()
    );
  });

  it("every fact of what an app acts as moves its French note", () => {
    setAmbientCatalogLocale("fr");
    type Person = Extract<
      ComponentProps<typeof AppConsent>["app"]["actsAs"],
      { kind: "person" }
    >;
    const person = MENTEO.actsAs as unknown as Person;
    const note = (facts: typeof person.facts) =>
      actsAsNote({ ...person, facts }, "Menteo");
    const base = {
      trusted: false,
      canApprove: false,
      canDelete: false,
      asksOrdinaryApproval: false,
    };
    const change: Record<keyof typeof ACTS_AS_FACTS_SAID, typeof base> = {
      trusted: { ...base, trusted: true },
      canApprove: { ...base, canApprove: true },
      canDelete: { ...base, canDelete: true },
      // Only a trusted app can use it: compared with the trusted note below.
      asksOrdinaryApproval: {
        ...base,
        trusted: true,
        asksOrdinaryApproval: true,
      },
    };
    for (const key of Object.keys(change) as Array<keyof typeof change>) {
      const from =
        key === "asksOrdinaryApproval" ? { ...base, trusted: true } : base;
      expect(note(change[key]), key).not.toBe(note(from));
    }
    for (const facts of [
      base,
      { ...base, trusted: true },
      { ...base, canApprove: true },
      { ...base, canDelete: true },
    ]) {
      const said = note(facts);
      expect(said).not.toMatch(ENGLISH_WORDS);
      expect(said).not.toMatch(/\bpod\b|comme vous/i);
      expect(said).toContain("Menteo");
    }
    expect(note({ ...base, trusted: true })).toContain("en votre nom");
    // A trusted app that asks for the ordinary approval: not "never", and the
    // sentence says it is the person's to turn on and what stays on Synap's page.
    const asks = note({ ...base, trusted: true, asksOrdinaryApproval: true });
    expect(asks).not.toContain("jamais");
    expect(asks).toContain(
      "Si vous l’activez, vous pouvez approuver les modifications courantes d’un geste dans Menteo"
    );
    expect(asks).toContain(
      "Envoyer, supprimer, partager ou payer passe toujours par la page de Synap"
    );
    // Not asked: the words as before.
    expect(note({ ...base, trusted: true })).toContain(
      "l’application elle-même ne peut jamais approuver"
    );
    expect(note({ ...base, canApprove: true })).toContain(
      "approbations comprises"
    );
  });

  it("every refusal the server can send is French, with its own words", () => {
    setAmbientCatalogLocale("fr");
    const source = readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        "../../../../../packages/api/src/routers/oauth/consent.ts"
      ),
      "utf8"
    );
    const union = source.slice(
      source.indexOf("export type AuthorizeRefusal ="),
      source.indexOf("export interface AuthorizeParams")
    );
    const codes = [...union.matchAll(/"([a-z_]+)"/g)]
      .map((m) => m[1]!)
      .filter((c) => c !== "login_required" && c !== "pod_credential_required");
    expect(codes.length).toBeGreaterThan(12);
    const seen = new Map<string, string>();
    for (const code of [...codes, "app_not_for_you"]) {
      const said = refusalWords(
        { data: { reasonCode: code } },
        "menteo.example",
        "ENGLISH FALLBACK"
      );
      expect(said, code).toBeTruthy();
      expect(said, code).not.toBe("ENGLISH FALLBACK");
      expect(said, code).not.toMatch(
        /\bpod\b|client_id|redirect_uri|PUBLIC_URL/
      );
      expect(seen.get(said!), `${code} repeats ${seen.get(said!)}`).toBe(
        undefined
      );
      seen.set(said!, code);
    }
  });

  it("pins the words of the refusals that matter", () => {
    setAmbientCatalogLocale("fr");
    const said = (reasonCode: string) =>
      refusalWords({ data: { reasonCode } }, "Menteo", "x");
    expect(said("connection_ended")).toBe(
      "La connexion de Menteo s’est terminée pendant votre connexion : connectez-la de nouveau."
    );
    expect(said("grant_changed")).toBe(
      "Ce que Menteo peut faire a changé depuis l’affichage de cette page : relisez-le."
    );
    expect(said("app_not_approved")).toContain("Demandez-lui d’approuver");
    expect(said("no_pod_access")).toContain(
      "Demandez d’abord à un administrateur"
    );
    expect(said("app_not_for_you")).toContain(
      "seul ce membre peut s’y connecter"
    );
    expect(said("no_shared_space")).toContain("en votre nom");
  });

  it("says whose work the sessions are, and what the page calls things", () => {
    setAmbientCatalogLocale("fr");
    expect(permissionLabelNamed("session.read", {})).toBe(
      "Lire le travail de l’assistant"
    );
    expect(permissionLabelNamed("session.update", {})).toBe(
      "Modifier le travail de l’assistant"
    );
    const catalog = JSON.stringify(fr);
    expect(catalog).not.toMatch(/Connectés|Vu pour la première|Affiner/);
    expect(fr["facts.firstSeen"]).toBe("Première visite");
    expect(fr["revoke.link"]).toBe("Apps connectées");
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
