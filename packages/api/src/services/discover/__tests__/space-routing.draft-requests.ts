/**
 * DRAFT: the founder's real requests for routing (space contract lot L3).
 *
 * THESE ARE DRAFTS WRITTEN BY AN AGENT, NOT THE FOUNDER'S WORDS. The founder
 * said "you can draft" and edits the pod document "Routing test: 10 draft
 * requests for the founder to validate" (the same ten, with the same expected
 * space). When he edits one there, change it here too: this file is the
 * fixture of `capability.find-intents.test.ts`.
 *
 * Nothing private is used. Each space below carries its template purpose and
 * kinds as the pod shows them in `synap_orient` (public template text); the
 * `intents` are PROPOSED declarations, written by the same agent: nothing
 * here is stored on the live pod (declaring them is a separate step, a
 * catalog publish for Content OS, Builder and Brand).
 */

export interface DraftSpace {
  id: string;
  name: string;
  purpose: string;
  kinds: string[];
  /** PROPOSED requests the space would declare (en and fr, as the owner would write them). */
  intents: Array<{ phrase: string; locale: "en" | "fr" }>;
}

export const DRAFT_SPACES: DraftSpace[] = [
  {
    id: "808939d1-86b3-4c52-a153-ae06ece2c54e",
    name: "Builder",
    purpose:
      "Capture the real engineering surface: the apps that are shipped, where their code lives, what runs behind them, where they deploy, and what is in flight.",
    kinds: ["devplane_app", "devplane_service", "devplane_environment"],
    intents: [
      { phrase: "record a technical decision", locale: "en" },
      { phrase: "noter une décision technique", locale: "fr" },
      { phrase: "check what is deployed", locale: "en" },
      { phrase: "voir ce qui est déployé", locale: "fr" },
    ],
  },
  {
    id: "9f93c23b-4774-48ec-83b0-aaa570f5441d",
    name: "Content OS",
    purpose:
      "Stand up the editorial engine: the pillars you are known for, the platforms you publish on, the cadence you can sustain, and the posts in the system.",
    kinds: ["pillar", "platform", "post"],
    intents: [
      { phrase: "write a LinkedIn post", locale: "en" },
      { phrase: "rédiger un post LinkedIn", locale: "fr" },
      { phrase: "plan the editorial calendar", locale: "en" },
      { phrase: "planifier le calendrier éditorial", locale: "fr" },
      { phrase: "write our brand story", locale: "en" },
      { phrase: "écrire l’histoire de notre marque", locale: "fr" },
    ],
  },
  {
    id: "f001a1a7-56d1-4734-8b9a-cbbe9c28bb01",
    name: "Brand",
    purpose:
      "The one Brand space for every brand on the pod: identity, colors, fonts, assets, voice and rules.",
    kinds: [
      "brand-identity",
      "brand-voice-guide",
      "brand-color",
      "brand-asset",
    ],
    intents: [
      { phrase: "check the brand voice", locale: "en" },
      { phrase: "vérifier le ton de la marque", locale: "fr" },
      { phrase: "store a logo or a brand asset", locale: "en" },
      { phrase: "write our brand story", locale: "en" },
      { phrase: "écrire l’histoire de notre marque", locale: "fr" },
    ],
  },
  {
    id: "f73f40f0-c023-4f2e-b55a-10d3f7539b1f",
    name: "CRM",
    purpose:
      "Turn the commercial motion into a usable pipeline: companies, people, active deals and an explicit next step for every deal.",
    kinds: ["company", "person", "deal", "outreach-touch"],
    intents: [
      { phrase: "log a deal", locale: "en" },
      { phrase: "enregistrer une opportunité", locale: "fr" },
      { phrase: "follow up with a prospect", locale: "en" },
      { phrase: "relancer un prospect", locale: "fr" },
    ],
  },
  {
    id: "38f3053c-11de-4e1d-95d6-9ef38506ff43",
    name: "Finance",
    purpose:
      "Capture the real money model: where cash sits, what revenue comes in, what it burns on, and the current runway.",
    kinds: ["account", "revenue-stream", "expense", "budget"],
    intents: [
      { phrase: "know our runway", locale: "en" },
      { phrase: "connaître notre runway", locale: "fr" },
      { phrase: "record an expense", locale: "en" },
      { phrase: "enregistrer une dépense", locale: "fr" },
    ],
  },
  {
    id: "708edb59-2299-42d4-9f7b-4c8424aed5c6",
    name: "Operations",
    purpose:
      "Capture the real client-delivery motion: the engagements running now, the deliverables due inside them, and the contracts that govern them.",
    kinds: ["engagement", "deliverable", "contract", "client-briefing"],
    intents: [
      { phrase: "prepare a client deliverable", locale: "en" },
      { phrase: "préparer un livrable client", locale: "fr" },
    ],
  },
];

export type DraftExpectation =
  | { kind: "space"; name: string; match: "phrase" | "words" }
  | { kind: "tie"; names: string[] }
  | { kind: "none" };

export interface DraftRequest {
  n: number;
  locale: "en" | "fr";
  /** What the founder would type to an AI. */
  request: string;
  expect: DraftExpectation;
  /** Why this request is in the list. */
  why: string;
}

export const DRAFT_REQUESTS: DraftRequest[] = [
  {
    n: 1,
    locale: "en",
    request: "Write a LinkedIn post about this week's launch",
    expect: { kind: "space", name: "Content OS", match: "phrase" },
    why: "A declared request, said as declared.",
  },
  {
    n: 2,
    locale: "fr",
    request: "Rédige-moi un post LinkedIn sur le lancement de cette semaine",
    expect: { kind: "space", name: "Content OS", match: "phrase" },
    why: "The same request in French: accents and French glue words fold.",
  },
  {
    n: 3,
    locale: "fr",
    request: "Je voudrais vérifier le ton de la marque avant de publier",
    expect: { kind: "space", name: "Brand", match: "phrase" },
    why: "A French request that also mentions publishing: Brand declares it, Content OS does not.",
  },
  {
    n: 4,
    locale: "en",
    request: "Log a deal with the new prospect and set the next step",
    expect: { kind: "space", name: "CRM", match: "phrase" },
    why: "Two of CRM's own words (deal, prospect) in a longer sentence.",
  },
  {
    n: 5,
    locale: "fr",
    request: "Le runway, je veux le connaître",
    expect: { kind: "space", name: "Finance", match: "words" },
    why: "The declared words in another order: a words match, said as such.",
  },
  {
    n: 6,
    locale: "en",
    request: "Write our brand story",
    expect: { kind: "tie", names: ["Brand", "Content OS"] },
    why: "AMBIGUOUS: two spaces declare it: the AI must say so and let the project pick.",
  },
  {
    n: 7,
    locale: "fr",
    request: "Note la décision technique sur le choix de la base de données",
    expect: { kind: "space", name: "Builder", match: "phrase" },
    why: "A French decision about the code: Builder, not a space that merely holds decisions.",
  },
  {
    n: 8,
    locale: "fr",
    request: "Enregistre une dépense de quarante euros pour l’hébergement",
    expect: { kind: "space", name: "Finance", match: "phrase" },
    why: "A French request with an elision (l’hébergement) and a number in words.",
  },
  {
    n: 9,
    locale: "fr",
    request: "Je dois préparer quelque chose pour un client",
    expect: { kind: "space", name: "Operations", match: "words" },
    why: "WEAK: two words of three: Operations is the best guess, shown as a words match to confirm.",
  },
  {
    n: 10,
    locale: "fr",
    request: "Quel temps fera-t-il demain à Lisbonne ?",
    expect: { kind: "none" },
    why: "Matches no space: the AI says no space fits instead of guessing.",
  },
];
