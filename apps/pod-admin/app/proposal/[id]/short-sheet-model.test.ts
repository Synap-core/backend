/**
 * Which requests the confirm window shows in short, and with which facts
 * (`short-sheet-model.ts`). Each fact is there, and each one missing shows
 * the whole request.
 */
import { describe, expect, it } from "vitest";
import {
  linksIn,
  restoreUntil,
  shortSheet,
  showsWhole,
  type ShortSheetFacts,
  type ShortSheetRequest,
} from "./short-sheet-model";
import {
  APP_ID,
  TEXT,
  deleteRequest,
  emailRequest,
  messageRequest,
} from "./short-sheet-fixture";

const sheet = {
  clientId: APP_ID,
  returnTo: null,
  expectedRevision: null,
  state: null,
};
const ask = (
  request: ShortSheetRequest,
  over: Partial<Parameters<typeof shortSheet>[0]> = {}
) =>
  shortSheet({
    request,
    revision: 0,
    sheet,
    target: { trusted: true, redirectUris: [] },
    targetFailed: false,
    framed: false,
    ...over,
  });
const facts = (request: ShortSheetRequest): ShortSheetFacts => {
  const answer = ask(request);
  if (answer.view !== "short") throw new Error(`drew ${answer.view}`);
  return answer.facts;
};
const LONG = { view: "long" };

describe("an email to send", () => {
  it("says who asked, to whom, from which account, the subject and the whole text", () => {
    expect(facts(emailRequest())).toEqual({
      app: "Atelier",
      revision: 0,
      kind: "email",
      to: [{ name: "Ada Lovelace", address: "ada@exemple.fr" }],
      service: null,
      account: "grace@exemple.fr",
      subject: "Facture F-2031",
      text: TEXT,
      firstTo: 0,
      links: [],
    });
  });

  it("says a first message, and lists the links", () => {
    expect(
      facts(
        emailRequest({
          parameters: { body: "Voir https://exemple.fr/devis." },
          send: { firstTo: ["ada@exemple.fr"] },
        })
      )
    ).toMatchObject({ firstTo: 1, links: ["https://exemple.fr/devis"] });
  });

  it("names every recipient, each by its own name", () => {
    expect(
      facts(
        emailRequest({
          parameters: { to: "Ada <ada@exemple.fr>, alan@exemple.fr" },
          send: { recipientName: null, firstTo: ["alan@exemple.fr"] },
        })
      )
    ).toMatchObject({
      to: [
        { name: "Ada", address: "ada@exemple.fr" },
        { name: null, address: "alan@exemple.fr" },
      ],
      firstTo: 1,
    });
  });

  it.each<[string, ShortSheetRequest]>([
    ["the account is not known", emailRequest({ send: { account: "" } })],
    ["no recipient", emailRequest({ parameters: { to: "" } })],
    ["an address that is not one", emailRequest({ parameters: { to: "ada" } })],
    [
      "more recipients than it can list",
      emailRequest({
        parameters: { to: "a@x.fr, b@x.fr, c@x.fr, d@x.fr" },
        send: { recipientName: null },
      }),
    ],
    [
      "a recipient's name that does not show",
      emailRequest({
        parameters: { to: "\u3164 <a@x.fr>, b@x.fr" },
        send: { recipientName: null },
      }),
    ],
    [
      "an address line of two lines",
      emailRequest({ parameters: { to: "ada@exemple.fr\nalan@exemple.fr" } }),
    ],
    ["no subject", emailRequest({ parameters: { subject: " " } })],
    [
      "a subject of two lines",
      emailRequest({ parameters: { subject: "Facture\r\nSuite" } }),
    ],
    ["no text", emailRequest({ parameters: { body: "" } })],
    ["a text that is not one", emailRequest({ parameters: { body: 4 } })],
    [
      "a character that does not show",
      emailRequest({ parameters: { body: "Bonjour\u200B" } }),
    ],
    ["one more parameter", emailRequest({ parameters: { cc: "a@b.fr" } })],
    ["files to send", emailRequest({ data: { files: [{ name: "a.pdf" }] } })],
    ["no facts from the pod", { ...emailRequest(), confirm: undefined }],
    [
      "no send among them",
      { ...emailRequest(), confirm: { app: emailRequest().confirm.app } },
    ],
  ])("shows the whole request: %s", (_why, request) => {
    expect(ask(request)).toEqual(LONG);
  });
});

describe("a message in a conversation", () => {
  it("says to whom, through which tool and from which account", () => {
    expect(facts(messageRequest({ send: { first: true } }))).toMatchObject({
      kind: "message",
      to: [{ name: "Ada Lovelace", address: "+33612345678" }],
      service: "WhatsApp",
      account: "Grace (+33 6 12)",
      subject: null,
      text: TEXT,
      firstTo: 1,
    });
  });

  it.each<[string, ShortSheetRequest]>([
    ["no account", messageRequest({ outbound: { account: null } })],
    [
      "an unnamed account",
      messageRequest({ outbound: { account: { label: null } } }),
    ],
    ["no recipient", messageRequest({ outbound: { recipient: null } })],
    [
      "another person than the conversation's",
      messageRequest({ send: { recipientId: "someone-else" } }),
    ],
    [
      "a tool that is not known",
      messageRequest({ outbound: { serviceId: null } }),
    ],
    [
      "a subject its tool does not take",
      messageRequest({ data: { subject: "A" } }),
    ],
    ["a message on hold", messageRequest({ data: { held: { reason: "x" } } })],
    ["no text", messageRequest({ data: { body: "" } })],
  ])("shows the whole request: %s", (_why, request) => {
    expect(ask(request)).toEqual(LONG);
  });
});

describe("a deletion", () => {
  it("says what goes, what goes with it, and that no date ends the way back", () => {
    expect(facts(deleteRequest())).toEqual({
      app: "Atelier",
      revision: 0,
      kind: "delete",
      name: "Devis D-118",
      recordKind: "note",
      goes: { fields: 6, links: 4, document: true, roles: [], versions: false },
      restore: { days: null },
    });
  });

  it("a document goes with its versions, and comes back for 30 days", () => {
    expect(
      facts(deleteRequest({ targetType: "document", days: 30 }))
    ).toMatchObject({
      recordKind: null,
      goes: { versions: true },
      restore: { days: 30 },
    });
  });

  it("says when it cannot be taken back", () => {
    expect(
      facts(deleteRequest({ removal: { recoverable: false } }))
    ).toMatchObject({ restore: null });
  });

  it.each<[string, ShortSheetRequest]>([
    ["no name", deleteRequest({ removal: { name: undefined } })],
    [
      "how long it can come back is not known",
      { ...deleteRequest(), confirm: { app: deleteRequest().confirm.app } },
    ],
    ...(
      ["propertyCount", "relationCount", "hasDocument", "roles"] as const
    ).map((key): [string, ShortSheetRequest] => [
      `${key} was not measured`,
      deleteRequest({ removal: { [key]: undefined } }),
    ]),
    ["several records", { ...deleteRequest(), proposalType: "delete_pack" }],
    ["for good", { ...deleteRequest(), proposalType: "purge" }],
    ["another object", { ...deleteRequest(), targetType: "view" }],
  ])("shows the whole request: %s", (_why, request) => {
    expect(ask(request)).toEqual(LONG);
  });
});

describe("who, when and where", () => {
  it("waits only for the app's own read", () => {
    expect(ask(emailRequest(), { target: undefined })).toEqual({
      view: "wait",
    });
    expect(
      ask({ ...emailRequest(), proposalType: "update" }, { target: undefined })
    ).toEqual(LONG);
  });

  it.each<[string, Partial<Parameters<typeof shortSheet>[0]>]>([
    ["the app is not trusted", { target: { trusted: false } }],
    ["its read failed", { target: undefined, targetFailed: true }],
    ["inside a frame", { framed: true }],
    ["no revision read", { revision: undefined }],
    ["no app on the link", { sheet: { ...sheet, clientId: null } }],
    [
      "another app than the one that asked",
      { sheet: { ...sheet, clientId: "https://other.example.com/c.json" } },
    ],
  ])("shows the whole request: %s", (_why, over) => {
    expect(ask(emailRequest(), over)).toEqual(LONG);
  });

  it.each<[string, Partial<ShortSheetRequest>]>([
    ["they may not decide", { viewerCanReview: false }],
    ["the pod did not say whether they may", { viewerCanReview: undefined }],
    ["already approved", { status: "approved" }],
    ["its approval failed", { status: "approval_failed" }],
    [
      "its moment passed",
      { createdAt: "2020-01-01T00:00:00.000Z", lifetimeHours: 1 },
    ],
    ["the asker gave a reason", { review: { reasoning: "He is late." } }],
    ["something is still to set up", { setup: { ready: false } }],
    ["another kind of request", { proposalType: "update" }],
  ])("shows the whole request: %s", (_why, over) => {
    expect(ask({ ...emailRequest(), ...over })).toEqual(LONG);
  });
});

describe("what a text shows", () => {
  it("reads accents, line breaks and emojis as shown", () => {
    expect(showsWhole("Été\n\t👩‍💻 ❤️ 👍🏽 مرحبا")).toBe(true);
  });
  it.each(["\u202E", "\u200B", "\u00AD", "\u2066", "\u3164", "\u0007"])(
    "finds a character that does not show",
    (c) => {
      expect(showsWhole(`a${c}b`)).toBe(false);
    }
  );
  it("lists each link once, without the sentence's own punctuation", () => {
    expect(
      linksIn(
        "Voir (https://a.fr/x), www.b.fr et c.fr/devis. Puis https://a.fr/x ; écrire à ada@c.fr"
      )
    ).toEqual(["https://a.fr/x", "www.b.fr", "c.fr/devis"]);
  });
});

describe("the last day to take a deletion back", () => {
  const now = new Date(2027, 0, 2, 12).getTime();
  it("is a date in the person's language", () => {
    expect(restoreUntil(30, "fr", now)).toBe("1er février");
    expect(restoreUntil(30, "en-GB", now)).toBe("1 February");
  });
  it("names the year when it is another one", () => {
    expect(restoreUntil(30, "fr", new Date(2027, 11, 15).getTime())).toBe(
      "14 janvier 2028"
    );
  });
});
