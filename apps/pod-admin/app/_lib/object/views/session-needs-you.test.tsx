/**
 * The session page's Needs you and Proposed changes, RENDERED (react-dom/server;
 * pod-admin's vitest runs in node) against a tRPC client that records what
 * each read was asked and what each door was sent.
 *
 *   • Needs you draws this session's owed asks — the question, its options,
 *     the agent's recommendation marked — and answering one goes out through
 *     `focusSessions.answerOutput`, the door Review's answer sends to, with the
 *     slot's label and the fingerprint of the ask the reader saw. "Send
 *     answer" is pressed by calling the press handler the real control drew.
 *   • A session with nothing owed draws no Needs you at all.
 *   • Proposed changes lists only this session's pending proposals, each a
 *     door to its review.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { setPodAddress } from "../../../../lib/pod-address";

// The console knows its pod before any child mounts (`app/providers.tsx`); in the
// browser from the store, in a node test from the environment.
setPodAddress("https://pod.example.test");
process.env.POD_PUBLIC_URL = "https://pod.example.test";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ASK_COPY, askFingerprint, type Ask } from "@synap-core/types/ask";

const {
  SESSION_ID,
  ASK,
  handBack,
  owedHere,
  owedElsewhere,
  criterionSlot,
  criterionSlotOpenAsk,
  cluster,
  proposalHere,
  proposalElsewhere,
  calls,
  buttons,
  ownWords,
  seen,
} = vi.hoisted(() => {
  const SESSION_ID = "6f1c2c1e-0000-4000-8000-000000000001";
  const OTHER_SESSION_ID = "6f1c2c1e-0000-4000-8000-000000000002";
  const ASK = {
    mode: "choose",
    options: [
      { label: "Ship Monday", value: "monday" },
      { label: "Ship Friday", value: "friday", recommended: true },
    ],
  } as const;
  const signal = (over: Record<string, unknown>) => ({
    count: 1,
    groupKey: null,
    ageBucket: "recent",
    repeatCount: 1,
    occurredAt: "2026-10-24T09:00:00.000Z",
    category: "ai",
    ...over,
  });
  const owedHere = signal({
    id: "owed:here",
    kind: "owed-slot",
    title: "Which day do we ship?",
    why: "The launch post needs a date.",
    blockedReason: "decision",
    slotKind: "decision",
    ask: ASK,
    sessionTitle: "Launch plan",
    target: { kind: "session", id: SESSION_ID },
    // The asker, named by the pod on the signal (`askedBy` → `by`).
    by: {
      kind: "agent",
      id: "a0000000-0000-4000-8000-000000000001",
      label: "Claude-code",
    },
  });
  // An agent's hand-back (decision 79eb0b7b): the question with what it did
  // and what to look at, the first ref the picture.
  const handBack = signal({
    id: "owed:hand-back",
    kind: "owed-slot",
    title: "Readable at 34 px",
    why: "Readability at 34 px is a judgement, not a measure.",
    unblocks: "The redraw of the states that do not hold",
    blockedReason: "decision",
    slotKind: "decision",
    ask: {
      mode: "confirm",
      prompt: "Are the seven states readable at 34 px?",
      yes: { label: "Yes", recommended: true },
      did: "Drew the seven states side by side at 104 and 34 px.",
      show: [
        {
          kind: "entity",
          id: "e0000000-0000-4000-8000-0000000000aa",
          title: "Contact sheet",
        },
        {
          kind: "document",
          id: "d0000000-0000-4000-8000-0000000000bb",
          title: "Test page",
        },
      ],
    },
    target: { kind: "session", id: SESSION_ID },
    by: {
      kind: "agent",
      id: "a0000000-0000-4000-8000-000000000001",
      label: "Hermes",
    },
  });
  const owedElsewhere = signal({
    id: "owed:elsewhere",
    kind: "owed-slot",
    title: "Pick the other session's logo",
    ask: ASK,
    target: { kind: "session", id: OTHER_SESSION_ID },
  });
  // An escalated criterion, handed to the person to grade (`CRITERION_SLOT_ASK`).
  const criterionSlot = signal({
    id: "owed:criterion",
    kind: "owed-slot",
    title: "Check: Relay offers the same turn-on doors",
    why: "Checked 2 times and still not passing — mark it pass or fail.",
    blockedReason: "decision",
    slotKind: "criterion",
    criterionKey: "relay-approve",
    ask: {
      mode: "choose",
      options: [
        { label: "Pass", value: "pass" },
        { label: "Fail", value: "fail" },
      ],
    },
    target: { kind: "session", id: SESSION_ID },
  });
  // A criterion slot whose ask an agent rewrote: not a grade, graded elsewhere.
  const criterionSlotOpenAsk = signal({
    id: "owed:criterion-open",
    kind: "owed-slot",
    title: "Check: The Rules page turns a draft rule on",
    slotKind: "criterion",
    criterionKey: "activate-draft-rule",
    ask: {
      mode: "choose",
      allowOther: true,
      options: [{ label: "Pass", value: "pass" }],
    },
    target: { kind: "session", id: SESSION_ID },
  });
  const cluster = signal({
    id: "cluster:1",
    kind: "proposal-cluster",
    title: "Create task",
    class: "objectWork",
    target: { kind: "proposal", id: "7a000000-0000-4000-8000-000000000001" },
  });
  const proposal = (id: string, name: string, status = "pending") => ({
    id,
    status,
    proposalType: "create",
    targetType: "task",
    targetName: name,
    createdAt: new Date("2026-10-24T08:00:00.000Z"),
    agentActorName: "Claude-code",
    data: {},
    // What `proposals.list` stamps on each row.
    viewerCanReview: true,
    revisionHistory: [],
    class: "objectWork",
    revertable: true,
  });
  return {
    SESSION_ID,
    ASK,
    handBack,
    owedHere,
    owedElsewhere,
    criterionSlot,
    criterionSlotOpenAsk,
    cluster,
    proposalHere: proposal(
      "7a000000-0000-4000-8000-000000000001",
      "Draft the launch post"
    ),
    proposalElsewhere: proposal(
      "7a000000-0000-4000-8000-000000000002",
      "Another session's task"
    ),
    calls: [] as Array<[string, unknown]>,
    buttons: [] as Array<{ children?: unknown; onPress?: () => void }>,
    /** Each "Something else…" drawn, with where it sends the words. */
    ownWords: [] as Array<{ onSend: (words: string) => void }>,
    /** What the reads return, per test. */
    seen: {
      /** `focusSessions.provideOptions`: null = still loading. */
      provide: null as unknown,
      signals: [] as unknown[],
      proposals: [] as unknown[],
      /** `chat.getMessages`: the room's latest messages, newest first. */
      room: [] as unknown[],
      /** What the reply box holds (null = React's own empty start). */
      replyDraft: null as string | null,
      /** `agentUsers.roster`: the agents and why each can't start. */
      roster: [] as unknown[],
      /** A read that failed: with no data yet, or a poll after a good read. */
      failed: { signals: null, proposals: null } as Record<
        "signals" | "proposals",
        null | "first-read" | "poll"
      >,
    },
  };
});

vi.mock("../../presence/use-approve", () => ({
  useBatchApproveProposals: () => ({
    mutateAsync: async () => ({ results: [] }),
    isPending: false,
  }),
}));

// The media door signs through react-query: drawn as a marker here.
vi.mock("../../media/media-view", async () => {
  const { createElement } = await import("react");
  return {
    MediaView: (props: { media: { documentId?: string }; alt: string }) =>
      createElement("img", {
        "data-media": props.media.documentId,
        alt: props.alt,
      }),
  };
});

vi.mock("next/navigation", () => ({
  usePathname: () => `/sessions/${SESSION_ID}`,
  useRouter: () => ({ replace() {}, push() {} }),
}));

// The reply box's text, forced so a static render can press Send reply with
// words in it; every other state is React's.
vi.mock("react", async (importOriginal) => {
  const real = await importOriginal<typeof import("react")>();
  return {
    ...real,
    useState: ((init: unknown) =>
      init === "" && seen.replyDraft !== null
        ? [seen.replyDraft, () => {}]
        : real.useState(init)) as unknown as typeof real.useState,
  };
});

// "Something else…" (its own test: own-words.test.tsx), drawn as its door and
// handing the test where its words go — node cannot open its field.
vi.mock("../../../(admin)/review/_lib/own-words", async () => {
  const { createElement } = await import("react");
  const { en } = await import("../../request/copy");
  return {
    OwnWords: (props: { onSend: (words: string) => void }) => {
      ownWords.push(props);
      buttons.push({ children: en["ask.other"] });
      return createElement("button", { type: "button" }, en["ask.other"]);
    },
  };
});

// The real controls, with Button swapped for one that hands its press
// handler to the test — node has no DOM to click in.
vi.mock("@heroui/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@heroui/react")>();
  const { createElement } = await import("react");
  return {
    ...actual,
    Button: (props: { children?: unknown; onPress?: () => void }) => {
      buttons.push(props);
      return createElement(
        "button",
        { type: "button" },
        props.children as never
      );
    },
  };
});

vi.mock("../../../../lib/trpc", () => {
  const door = (name: string) => ({
    useMutation: () => ({
      mutate: (input: unknown) => calls.push([name, input]),
      isPending: false,
      error: null,
    }),
  });
  return {
    trpc: {
      useUtils: () => ({}),
      signals: {
        list: {
          useQuery: (input: { sessionId?: string }) => {
            calls.push(["signals.list", input]);
            // The pod narrows to the session it is asked about; asked for
            // none, it answers with every session's.
            const all = seen.signals as Array<{
              target?: { id?: string } | null;
            }>;
            const failed = seen.failed.signals;
            return {
              data:
                failed === "first-read"
                  ? undefined
                  : {
                      signals: input.sessionId
                        ? all.filter(
                            (s) =>
                              s.target?.id === input.sessionId ||
                              (s as { kind?: string }).kind ===
                                "proposal-cluster"
                          )
                        : all,
                    },
              isLoading: false,
              error: failed ? new Error("pod unreachable") : null,
              dataUpdatedAt: 1,
              refetch() {},
            };
          },
        },
      },
      presence: {
        sensitivity: { useQuery: () => ({ data: undefined }) },
      },
      // The spaces the person holds: what names the space of a refused request.
      workspaces: {
        list: {
          useQuery: () => ({
            data: [
              { id: "99999999-9999-4999-8999-999999999999", name: "Sales" },
            ],
          }),
        },
      },
      // The hand-back's picture: a stored image file.
      entities: {
        get: {
          useQuery: (input: { id: string }) => {
            calls.push(["entities.get", input]);
            return {
              data: {
                entity: {
                  id: input.id,
                  documentId: "doc-sheet",
                  properties: { mimeType: "image/png" },
                },
              },
              isLoading: false,
              error: null,
              refetch() {},
            };
          },
        },
      },
      agentUsers: {
        roster: {
          useQuery: () => ({
            data: { agents: seen.roster, computers: [] },
            isLoading: false,
            isError: false,
            error: null,
            refetch() {},
          }),
        },
      },
      chat: {
        getMessages: {
          useQuery: (input: unknown) => {
            calls.push(["chat.getMessages", input]);
            return {
              data: { messages: seen.room, hasMore: false },
              isLoading: false,
              error: null,
              refetch() {},
            };
          },
        },
        sendMessage: door("chat.sendMessage"),
      },
      proposals: {
        list: {
          useQuery: (input: { sessionId?: string; proposalIds?: string[] }) => {
            calls.push(["proposals.list", input]);
            const all = seen.proposals as Array<{
              id: string;
              sessionId?: string;
            }>;
            const failed = seen.failed.proposals;
            return {
              data:
                failed === "first-read"
                  ? undefined
                  : {
                      items: input.sessionId
                        ? all.filter(
                            (p) =>
                              p.id === proposalHere.id ||
                              p.sessionId === input.sessionId
                          )
                        : input.proposalIds
                          ? all.filter((p) => input.proposalIds!.includes(p.id))
                          : all,
                      pagination: { hasMore: false },
                    },
              isLoading: false,
              error: failed ? new Error("pod unreachable") : null,
              refetch() {},
            };
          },
        },
      },
      focusSessions: {
        get: {
          useQuery: () => ({
            data: { participants: [{ name: "Claude-code" }] },
          }),
        },
        answerOutput: door("focusSessions.answerOutput"),
        provideOptions: {
          useQuery: () => ({
            data: seen.provide ?? undefined,
            isLoading: seen.provide === null,
            error: null,
            refetch() {},
          }),
        },
        attestOutput: door("focusSessions.attestOutput"),
        grade: door("focusSessions.grade"),
        evaluate: door("focusSessions.evaluate"),
        unblockOutput: door("focusSessions.unblockOutput"),
        askAboutSlot: door("focusSessions.askAboutSlot"),
      },
    },
  };
});

import {
  CriterionGrade,
  CriterionVerdict,
  criterionGradeSignals,
  NeedsYouSection,
  ProposedChangesSection,
} from "./session-needs-you";
import { AskAnswer } from "../../../(admin)/review/_lib/ask-answer";
import { HandBackCard } from "./hand-back-card";
import { CriteriaSection } from "./session-body";
import { reviewRows } from "../../../(admin)/review/_lib/review-rows";
import {
  REQUEST_CATALOGS,
  en as REQUEST_EN,
  jobNoun,
} from "../../request/copy";
import { createT, setAmbientCatalogLocale } from "@synap-core/types/i18n";

/** Visible text only — attributes and tags stripped. */
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

const count = (haystack: string, needle: RegExp) =>
  (haystack.match(new RegExp(needle, "g")) ?? []).length;

afterEach(() => {
  seen.failed.signals = null;
  seen.failed.proposals = null;
  seen.room = [];
  seen.replyDraft = null;
});

function render(node: ReactElement): string {
  calls.length = 0;
  buttons.length = 0;
  ownWords.length = 0;
  return renderToStaticMarkup(node);
}

describe("Needs you — the session's own asks, answered in place", () => {
  it("draws this session's ask: the question, its options, the recommendation marked", () => {
    seen.signals = [owedHere, owedElsewhere, cluster];
    const html = render(<NeedsYouSection sessionId={SESSION_ID} />);
    const seenText = text(html);

    expect(calls).toContainEqual([
      "signals.list",
      expect.objectContaining({ lens: "needs-you", sessionId: SESSION_ID }),
    ]);
    expect(seenText).toContain("Needs you");
    expect(seenText).toContain("Which day do we ship?");
    expect(seenText).toContain("The launch post needs a date.");
    // The why, unlabelled and clamped.
    expect(html).toContain("data-ask-why-clamped");
    expect(seenText).not.toContain(ASK_COPY.whyHeading);
    expect(seenText).toMatch(/Ship Monday .*Ship Friday Recommended/);
    expect(seenText.match(/Recommended/g)).toHaveLength(1);
    // Another session's ask, and a proposal (its own section), are not here.
    expect(seenText).not.toContain("Pick the other session's logo");
    expect(seenText).not.toContain("Create task");
    // The asker is a NAMED mark (decision 4, 2026-10-26): never a sentence,
    // never "An agent", never "It is waiting on your answer".
    expect(seenText).toContain("Claude-code");
    expect(seenText).not.toMatch(
      /An agent|waiting on your answer|Who is asking/
    );
    // On its own page the mark is no door back to the session.
    expect(html).not.toMatch(/<a [^>]*>(?:(?!<\/a>)[\s\S])*Claude-code/);
    expect(seenText).not.toContain("Launch plan");
  });

  it("everywhere else (Review) the asker's mark is the door to its session", () => {
    const row = reviewRows([owedHere] as never, new Map())[0];
    if (row?.detail?.kind !== "ask") throw new Error("expected an ask row");
    const html = render(
      <AskAnswer
        slot={row.detail.slot}
        live={row.detail.slot}
        onSettled={() => {}}
        onClose={() => {}}
      />
    );
    expect(html).toMatch(
      /<a [^>]*href="[^"]+"[^>]*>(?:(?!<\/a>)[\s\S])*Claude-code/
    );
    expect(text(html)).not.toMatch(/An agent|waiting on your answer/);
  });

  it("the founder's card (2026-10-26): the question ONCE, the cause named, Yes / No with icon, tone and the pick", () => {
    const title = "Four observations will confirm or kill H1 and H2";
    const founder = {
      sessionId: SESSION_ID,
      label: `Decide: ${title}`,
      sessionTitle: `Decide: ${title}`,
      ask: {
        mode: "confirm",
        prompt: `Accept: ${title}?`,
        yes: { recommended: true, description: "Marks it accepted" },
        no: { description: "Marks it rejected" },
      },
      why: `${title}. Each one is dated.`,
      claimedDone: false,
      blockedReason: "decision",
      owedSince: "2026-10-18T09:00:00.000Z",
      askerName: null,
      askCause: { kind: "decision" as const },
    };
    const html = render(
      <AskAnswer
        slot={founder as never}
        live={founder as never}
        onSettled={() => {}}
        onClose={() => {}}
      />
    );
    const seenText = text(html);
    expect(seenText.split(title)).toHaveLength(2);
    expect(seenText).not.toMatch(
      /Decide:|Accept:|An agent|waiting on your answer|Question|Answer the agent/
    );
    expect(seenText).toContain("From a proposed decision");
    // One row: Yes, No and Not now…; what each does under it. The pick is
    // the solid button, so no chip says it; no note field.
    const row = html.slice(
      html.indexOf("data-ask-answer-row"),
      html.indexOf("Marks it accepted")
    );
    expect(row).toMatch(
      new RegExp(`>Yes<[\\s\\S]*>No<[\\s\\S]*>${ASK_COPY.notNow}…<`)
    );
    expect(seenText).toMatch(/Yes Marks it accepted/);
    expect(seenText).toContain("No Marks it rejected");
    expect(seenText).not.toContain(ASK_COPY.recommended);
    expect(seenText).not.toContain(ASK_COPY.addNote);
    // The person's own words: one quiet door under the row.
    expect(buttons.some((b) => b.children === REQUEST_EN["ask.other"])).toBe(
      true
    );
    expect(html).not.toContain("<textarea");
    const yes = buttons.find((b) => b.children === "Yes") as
      { color?: string; variant?: string; startContent?: unknown } | undefined;
    expect(yes).toMatchObject({ color: "success", variant: "solid" });
    expect(yes?.startContent).toBeTruthy();
  });

  it("a confirm's own words go to the AI in the session room; the request stays open", () => {
    const slot = {
      sessionId: SESSION_ID,
      label: "Ship it on Friday?",
      sessionTitle: "Launch plan",
      ask: { mode: "confirm", prompt: "Ship it on Friday?" },
      why: null,
      claimedDone: false,
      blockedReason: "decision",
      owedSince: null,
      askerName: null,
      askCause: null,
    };
    render(
      <AskAnswer
        slot={slot as never}
        live={slot as never}
        onSettled={() => {}}
        onClose={() => {}}
      />
    );
    expect(ownWords).toHaveLength(1);
    calls.length = 0;
    ownWords[0]!.onSend("Yes, but only on staging");
    // The person's message, never an answer and never a refusal.
    expect(calls).toEqual([
      [
        "focusSessions.askAboutSlot",
        {
          sessionId: SESSION_ID,
          expectedLabel: "Ship it on Friday?",
          askFingerprint: askFingerprint(slot.ask as unknown as Ask),
          askVersion: 1,
          note: "Yes, but only on staging",
        },
      ],
    ]);
  });

  it("answering sends the answer door Review uses, with the slot and the ask the reader saw", () => {
    seen.signals = [owedHere];
    render(<NeedsYouSection sessionId={SESSION_ID} />);
    const send = buttons.find((b) => b.children === "Send answer");
    expect(send?.onPress).toBeTypeOf("function");

    calls.length = 0;
    send!.onPress!();

    expect(calls).toEqual([
      [
        "focusSessions.answerOutput",
        {
          sessionId: SESSION_ID,
          expectedLabel: "Which day do we ship?",
          askVersion: 1,
          // The recommended option is the one picked until the reader moves.
          value: {
            type: "chip",
            chip: { label: "Ship Friday", value: "friday", recommended: true },
          },
          askFingerprint: askFingerprint(ASK as unknown as Ask),
        },
      ],
    ]);
  });

  it("draws nothing when the session owes the reader nothing", () => {
    seen.signals = [];
    expect(render(<NeedsYouSection sessionId={SESSION_ID} />)).toBe("");
    // A proposal waiting is not an ask: it has its own section.
    seen.signals = [cluster];
    expect(render(<NeedsYouSection sessionId={SESSION_ID} />)).toBe("");
  });

  it("a read that failed says so, with a retry — never drawn as nothing owed", () => {
    seen.signals = [];
    seen.failed.signals = "first-read";
    const seenText = text(render(<NeedsYouSection sessionId={SESSION_ID} />));
    expect(seenText).toContain("couldn’t be read");
    expect(seenText).toContain("Try again");
  });

  it("a poll that fails after a good read keeps the ask (and its answer) on screen", () => {
    seen.signals = [owedHere];
    seen.failed.signals = "poll";
    const seenText = text(render(<NeedsYouSection sessionId={SESSION_ID} />));
    expect(seenText).toContain("Which day do we ship?");
    expect(buttons.some((b) => b.children === "Send answer")).toBe(true);
    expect(seenText).toContain("couldn’t be read");
  });
});

describe("Proposed changes — this session's pending proposals", () => {
  it("lists only this session's pending proposals, each a door to its review", () => {
    seen.proposals = [proposalHere, proposalElsewhere];
    const html = render(<ProposedChangesSection sessionId={SESSION_ID} />);

    expect(calls).toContainEqual([
      "proposals.list",
      expect.objectContaining({ sessionId: SESSION_ID, status: "pending" }),
    ]);
    const seenText = text(html);
    expect(seenText).toContain("Changes asked during this work");
    expect(seenText).toContain("Draft the launch post");
    expect(seenText).toContain("Claude-code");
    expect(html).toContain(`href="/proposal/${proposalHere.id}"`);
    expect(seenText).not.toContain("Another session's task");
    expect(html).not.toContain(proposalElsewhere.id);
    // A row is decided on its review page, never from the row itself: the
    // only approve on the section is its ONE "Approve all N" (founder, 3 Dec
    // 2026), which asks to confirm before it sends.
    expect(seenText.match(/\bApprove\b/g)).toHaveLength(1);
    expect(seenText).toContain("Approve all 1");
  });

  // Review 0d30741a: the header's chip counts the changes to the work
  // itself; this section every change asked during it. Never both called
  // "proposed changes" with two different numbers.
  it("is named for what it counts, never 'Proposed changes'", () => {
    seen.proposals = [proposalHere];
    const seenText = text(
      render(<ProposedChangesSection sessionId={SESSION_ID} />)
    );
    expect(seenText).not.toContain("Proposed changes");
    expect(seenText).toContain("1 waiting for review");
  });

  it("what needs your input is capped, under a sub-heading of the same card, its hint only beside an Approve all", () => {
    const pageOnly = Array.from({ length: 7 }, (_, i) => ({
      ...proposalHere,
      id: `7a000000-0000-4000-8000-00000000010${i}`,
      sessionId: SESSION_ID,
      targetName: `Skill number ${i}`,
      data: twinData,
    }));
    seen.proposals = pageOnly;
    const html = render(<ProposedChangesSection sessionId={SESSION_ID} />);
    const seenText = text(html);
    // One surface: never a card inside the card.
    expect(html.match(/<section\b/g)).toHaveLength(1);
    expect(html).toContain("data-sweep-apart");
    expect(seenText).toContain("Needs your input 7");
    expect(seenText).toContain("Skill number 4");
    expect(seenText).not.toContain("Skill number 5");
    expect(seenText).toContain("Show all 7");
    // No Approve all here, so nothing says what it leaves out.
    expect(seenText).not.toContain("Approve all");
    expect(seenText).not.toContain("Not part of Approve all");

    seen.proposals = [proposalHere, ...pageOnly];
    const both = text(
      render(<ProposedChangesSection sessionId={SESSION_ID} />)
    );
    expect(both).toContain("Approve all 1");
    expect(both).toContain("Not part of Approve all");
  });

  it('names an entity proposal by its kind, not the generic "Entity"', () => {
    seen.proposals = [
      {
        ...proposalHere,
        targetType: "entity",
        data: {},
        request: {
          data: { profileSlug: "task", title: "Draft the launch post" },
        },
      },
    ];
    const seenText = text(
      render(<ProposedChangesSection sessionId={SESSION_ID} />)
    );
    expect(seenText).toContain("Task · Claude-code");
    expect(seenText).not.toContain("Entity");
  });

  it("draws nothing when the session proposed nothing", () => {
    seen.proposals = [];
    expect(render(<ProposedChangesSection sessionId={SESSION_ID} />)).toBe("");
  });

  it("a read that failed says so — never drawn as nothing proposed", () => {
    seen.proposals = [];
    seen.failed.proposals = "first-read";
    const seenText = text(
      render(<ProposedChangesSection sessionId={SESSION_ID} />)
    );
    expect(seenText).toContain("couldn’t be read");
  });

  it("a poll that fails after a good read keeps the proposals listed", () => {
    seen.proposals = [proposalHere];
    seen.failed.proposals = "poll";
    const seenText = text(
      render(<ProposedChangesSection sessionId={SESSION_ID} />)
    );
    expect(seenText).toContain("Draft the launch post");
    expect(seenText).toContain("couldn’t be read");
  });
});

describe("Proposed changes over a review set (`/review?ids=`)", () => {
  const skill = {
    ...proposalHere,
    id: "7a000000-0000-4000-8000-000000000003",
    targetType: "skill",
    targetName: "Post to LinkedIn",
  };
  const gone = "7a000000-0000-4000-8000-000000000009";
  const twin = {
    ...proposalHere,
    id: "7a000000-0000-4000-8000-000000000004",
    targetName: "Ada Lovelace",
    data: twinData,
  };

  it("one the person may not decide is listed apart and says who can, on the set and on a session", () => {
    const theirs = {
      ...proposalHere,
      id: "7a000000-0000-4000-8000-000000000005",
      sessionId: SESSION_ID,
      targetName: "Quarterly budget",
      workspaceId: "99999999-9999-4999-8999-999999999999",
      viewerCanReview: false,
      viewerCanReviewReason: "not-authorized: requires admin",
    };
    seen.proposals = [proposalHere, theirs];
    for (const section of [
      <ProposedChangesSection proposalIds={[proposalHere.id, theirs.id]} />,
      <ProposedChangesSection sessionId={SESSION_ID} />,
    ]) {
      const seenText = text(render(section));
      expect(seenText).toContain("Approve all 1");
      expect(seenText).toMatch(
        /Quarterly budget.*You can’t decide this because you aren’t part of the job it was filed in\. An admin of Sales who is in it can\./
      );
      // Said of that one alone.
      expect(seenText.match(/can’t decide/g)).toHaveLength(1);
    }
    // Filed outside any session: the role alone is enough, so no session is named.
    const filedAlone = { ...theirs, sessionId: null };
    seen.proposals = [proposalHere, filedAlone];
    expect(
      text(
        render(
          <ProposedChangesSection
            proposalIds={[proposalHere.id, filedAlone.id]}
          />
        )
      )
    ).toMatch(
      /Quarterly budget.*You can’t decide this request\. An admin of Sales can\./
    );
  });

  it("reads exactly the set, sweeps everything but what needs input, and lists that apart, each a door", () => {
    seen.proposals = [proposalHere, proposalElsewhere, skill, twin];
    const ids = [proposalHere.id, skill.id, twin.id, gone];
    const html = render(<ProposedChangesSection proposalIds={ids} />);
    expect(calls).toContainEqual([
      "proposals.list",
      expect.objectContaining({ proposalIds: ids, status: "pending" }),
    ]);
    const seenText = text(html);
    // Approve all takes everything (decision d3bf0b7b): the skill that acts
    // on its own too. Only the twin, which needs the person's choice, is apart.
    expect(seenText).toContain("Approve all 2");
    expect(seenText).toMatch(
      /Needs your input.*Ada Lovelace.*Asks you to choose/
    );
    expect(seenText).not.toMatch(/Needs your input.*Post to LinkedIn/);
    expect(html).toContain(`href="/proposal/${skill.id}"`);
    expect(html).toContain(`href="/proposal/${twin.id}"`);
    expect(seenText).not.toContain("Another session's task");
    // Named in the set, not listed: said, never folded into the count.
    expect(seenText).toContain("1 of this set no longer waits for you");
  });

  it("takes an irreversible item and an update pack, each marked for the reader only", () => {
    const send = {
      ...proposalHere,
      id: "7a000000-0000-4000-8000-000000000005",
      targetName: "Send the newsletter",
      revertable: false,
    };
    const pack = {
      ...proposalHere,
      id: "7a000000-0000-4000-8000-000000000006",
      proposalType: "update_pack",
      targetType: "entity",
      revertable: false,
      data: { data: { schema: 1, batchId: "b-1", items: [] } },
    };
    seen.proposals = [send, pack];
    const html = render(
      <ProposedChangesSection proposalIds={[send.id, pack.id]} />
    );
    const seenText = text(html);
    expect(seenText).toContain("Approve all 2");
    expect(seenText).toMatch(/Send the newsletter.*Can’t be undone/);
    expect(html).not.toContain("data-sweep-apart");
  });

  it("a set with nothing left says so; a failed read says it failed", () => {
    seen.proposals = [];
    expect(
      text(render(<ProposedChangesSection proposalIds={[gone]} />))
    ).toContain("Nothing in this set waits for you.");
    seen.failed.proposals = "first-read";
    const failed = text(
      render(<ProposedChangesSection proposalIds={[gone]} />)
    );
    expect(failed).toContain("This set couldn’t be read.");
    expect(failed).not.toContain("Nothing in this set waits for you.");
  });
});

/**
 * Layout A (founder, 2026-10-28): an escalated criterion is graded under the
 * criterion in the session's rail, through the same answer card, and Needs
 * you then leaves it out — the reader meets each grade once.
 */
describe("A criterion's grade — once, in the rail", () => {
  it("finds the slot that grades each criterion, only when its ask IS the grade", () => {
    const grades = criterionGradeSignals(
      [owedHere, criterionSlot, criterionSlotOpenAsk, owedElsewhere] as never,
      SESSION_ID
    );
    expect([...grades]).toEqual([["relay-approve", "owed:criterion"]]);
  });

  it("Needs you leaves out a criterion the rail grades, and keeps every other ask", () => {
    seen.signals = [owedHere, criterionSlot];
    const both = text(render(<NeedsYouSection sessionId={SESSION_ID} />));
    expect(both).toContain("same turn-on doors");
    expect(both).toContain("Which day do we ship?");

    const railed = text(
      render(
        <NeedsYouSection
          sessionId={SESSION_ID}
          gradedInRail={new Set(["relay-approve"])}
        />
      )
    );
    expect(railed).not.toContain("same turn-on doors");
    expect(railed).toContain("Which day do we ship?");
    expect(railed).toContain("1 waiting on you");
  });

  it("a check handed over with another ask is graded here, Pass or Fail, through the grade door", () => {
    seen.signals = [owedHere, criterionSlotOpenAsk];
    const html = render(<NeedsYouSection sessionId={SESSION_ID} />);
    const seenText = text(html);
    expect(seenText).toContain("The Rules page turns a draft rule on");
    expect(count(html, /data-owed-act="grade"/)).toBe(1);
    expect(seenText).toContain("Grade this check yourself:");
    noOtherApp(seenText);
    // Fail asks first: one press sends nothing (it can hold the work).
    buttons.find((b) => b.children === "Fail")!.onPress!();
    expect(calls.some(([name]) => name === "focusSessions.grade")).toBe(false);
    const pass = buttons.find((b) => b.children === "Pass")?.onPress;
    expect(pass).toBeTypeOf("function");
    pass!();
    // The owner's verdict, never the answer door (which would mark the slot
    // done while the verdict never moved).
    expect(calls).toContainEqual([
      "focusSessions.grade",
      {
        sessionId: SESSION_ID,
        criterionKey: "activate-draft-rule",
        verdict: "pass",
      },
    ]);
    expect(calls.some(([name]) => name === "focusSessions.answerOutput")).toBe(
      false
    );
  });

  it("with only railed grades left, Needs you draws nothing", () => {
    seen.signals = [criterionSlot];
    expect(
      render(
        <NeedsYouSection
          sessionId={SESSION_ID}
          gradedInRail={new Set(["relay-approve"])}
        />
      )
    ).toBe("");
  });

  it("the rail draws the grade as two buttons, Pass and Fail — no answer card", () => {
    seen.signals = [owedHere, criterionSlot];
    const html = render(
      <CriterionGrade sessionId={SESSION_ID} criterionKey="relay-approve" />
    );
    const seenText = text(html);
    const labels = buttons.map((b) => b.children);
    expect(labels).toEqual(["Pass", "Fail", "Add a note"]);
    // Founder, 2026-10-30: two clicks, not the generic answer card.
    expect(labels).not.toContain("Send answer");
    expect(labels).not.toContain("Message the AI");
    expect(seenText).not.toContain("Your answer");
    expect(seenText).not.toContain("From the session");
    // Under its own statement: the why is not said a second time.
    expect(seenText).not.toContain("Checked 2 times");
    // It reads Needs you's own query, never a second one.
    expect(calls).toContainEqual([
      "signals.list",
      expect.objectContaining({ lens: "needs-you", sessionId: SESSION_ID }),
    ]);
  });

  // Review 0d30741a: this grade's words were hand-written English beside a
  // twin that read the catalog. One look, its words from the catalog.
  it("its words come from the catalog: in French, French", () => {
    seen.signals = [owedHere, criterionSlot];
    setAmbientCatalogLocale("fr");
    try {
      render(
        <CriterionGrade sessionId={SESSION_ID} criterionKey="relay-approve" />
      );
      expect(buttons.map((b) => b.children)).toContain("Ajouter une note");
    } finally {
      setAmbientCatalogLocale("en");
    }
  });

  it("one click grades Pass through the answer door with the ask the reader saw; Fail asks first (its own DOM test)", () => {
    seen.signals = [criterionSlot];
    const ask = (criterionSlot as unknown as { ask: Ask }).ask;
    render(
      <CriterionGrade sessionId={SESSION_ID} criterionKey="relay-approve" />
    );
    calls.length = 0;
    buttons.find((x) => x.children === "Fail")!.onPress!();
    expect(calls).toEqual([]);
    for (const [label, value] of [["Pass", "pass"]] as const) {
      render(
        <CriterionGrade sessionId={SESSION_ID} criterionKey="relay-approve" />
      );
      const press = buttons.find((b) => b.children === label)?.onPress;
      expect(press).toBeTypeOf("function");
      calls.length = 0;
      press!();
      expect(calls).toEqual([
        [
          "focusSessions.answerOutput",
          {
            sessionId: SESSION_ID,
            expectedLabel: "Check: Relay offers the same turn-on doors",
            askVersion: 1,
            value: { type: "chip", chip: { label, value } },
            askFingerprint: askFingerprint(ask),
          },
        ],
      ]);
    }
  });

  it("a check the AI could not grade offers the owner's own grade, folded, with no ask filed", () => {
    seen.signals = [owedHere];
    const at = (held: "ai" | "stopped") => {
      buttons.length = 0;
      render(
        <CriterionGrade
          sessionId={SESSION_ID}
          criterionKey="audit"
          held={held}
        />
      );
      return buttons.map((b) => b.children);
    };
    // At rest: one control a check, never three.
    expect(at("ai")).toEqual(["Grade it yourself"]);
    expect(at("stopped")).toEqual(["Grade it, or have it graded again"]);
  });

  it("opened, it grades by hand; once the pod stopped trying, it can be graded again", () => {
    const open = (again: boolean) => {
      buttons.length = 0;
      render(
        <CriterionVerdict
          sessionId={SESSION_ID}
          criterionKey="audit"
          again={again}
          onSettled={() => {}}
        />
      );
      calls.length = 0;
      return buttons.map((b) => b.children);
    };
    expect(open(false)).toEqual(["Pass", "Fail", "Add a note"]);
    buttons.find((b) => b.children === "Pass")!.onPress!();
    expect(calls).toEqual([
      [
        "focusSessions.grade",
        { sessionId: SESSION_ID, criterionKey: "audit", verdict: "pass" },
      ],
    ]);
    expect(open(true)).toContain("Have it graded again");
    buttons.find((b) => b.children === "Have it graded again")!.onPress!();
    expect(calls).toEqual([
      ["focusSessions.evaluate", { sessionId: SESSION_ID }],
    ]);
  });

  // backend#2761: a check the AI failed twice files no slot, so its only grade
  // control in pod admin was gone, and a run held at its check gate with it.
  it("a check the AI used up is graded by the owner with no ask, through the grade door", () => {
    seen.signals = [];
    const html = render(
      <CriterionGrade
        sessionId={SESSION_ID}
        criterionKey="gate-is-green"
        spent
      />
    );
    // Why the control is here, and that the grade can be changed (#2761).
    expect(text(html)).toContain("automatic checks ran out");
    expect(text(html)).toContain("you can change it later");
    expect(count(html, /data-grade-buttons=/)).toBe(1);
    calls.length = 0;
    buttons.find((b) => b.children === "Pass")!.onPress!();
    expect(calls).toEqual([
      [
        "focusSessions.grade",
        {
          sessionId: SESSION_ID,
          criterionKey: "gate-is-green",
          verdict: "pass",
        },
      ],
    ]);
    // Fail asks first (its own DOM test: session-criterion-verdict.dom.test).
    calls.length = 0;
    buttons.find((b) => b.children === "Fail")!.onPress!();
    expect(calls).toEqual([]);
    // It is not a Needs you card.
    expect(render(<NeedsYouSection sessionId={SESSION_ID} />)).toBe("");
  });

  it("asked AND used up: one control, the ask's own", () => {
    seen.signals = [criterionSlot];
    const html = render(
      <CriterionGrade
        sessionId={SESSION_ID}
        criterionKey="relay-approve"
        spent
      />
    );
    expect(count(html, /data-grade-buttons=/)).toBe(1);
    expect(text(html)).not.toContain("Grade this check yourself:");
  });

  it("the criteria list offers it on a used-up check, past the cap too, and only to the owner", () => {
    seen.signals = [];
    const row = (key: string) => ({
      key,
      statement: `${key} holds`,
      verdict: "fail" as const,
      required: true,
    });
    const list = (gradeIn: string | null) =>
      render(
        <CriteriaSection
          rows={[row("used-up"), row("still-checked")]}
          verdict={null}
          failed={false}
          onRetry={() => undefined}
          gradeIn={gradeIn}
          graded={new Set(["still-checked"])}
          spent={new Set(["used-up"])}
          given={new Map()}
        />
      );
    expect(count(list(SESSION_ID), /data-grade-buttons=/)).toBe(1);
    expect(count(list(null), /data-grade-buttons=/)).toBe(0);
  });

  it("a check the owner graded keeps a Change grade door after a reload, pass or fail, and only for the owner", () => {
    seen.signals = [];
    const row = (key: string, verdict: "pass" | "fail") => ({
      key,
      statement: `${key} holds`,
      verdict,
      required: true,
    });
    const list = (gradeIn: string | null) => {
      buttons.length = 0;
      render(
        <CriteriaSection
          rows={[
            row("mine-pass", "pass"),
            row("mine-fail", "fail"),
            row("by-the-ai", "pass"),
          ]}
          verdict={null}
          failed={false}
          onRetry={() => undefined}
          gradeIn={gradeIn}
          graded={new Set(["by-the-ai"])}
          spent={new Set()}
          given={
            new Map([
              ["mine-pass", "pass"],
              ["mine-fail", "fail"],
            ])
          }
        />
      );
      return buttons.map((b) => b.children);
    };
    expect(list(SESSION_ID)).toEqual(["Change grade", "Change grade"]);
    expect(list(null)).toEqual([]);
  });

  it("draws nothing for a criterion with no grade waiting on the person", () => {
    seen.signals = [owedHere, criterionSlot, criterionSlotOpenAsk];
    expect(
      render(
        <CriterionGrade sessionId={SESSION_ID} criterionKey="grade-in-place" />
      )
    ).toBe("");
    expect(
      render(
        <CriterionGrade
          sessionId={SESSION_ID}
          criterionKey="activate-draft-rule"
        />
      )
    ).toBe("");
  });
});

describe("Needs you acts on every card here, never in another app (founder, 7 Dec 2026)", () => {
  const CHANNEL_ID = "6f1c2c1e-0000-4000-8000-0000000000c1";
  const about = (over: Record<string, unknown>) => ({
    count: 1,
    groupKey: `session:${SESSION_ID}`,
    ageBucket: "recent",
    repeatCount: 1,
    occurredAt: "2026-12-06T21:47:12.099Z",
    category: "ai",
    target: { kind: "session", id: SESSION_ID },
    sessionTitle: "Pod admin sidebar rebuild",
    ...over,
  });
  // The founder's card (7 Dec 2026): the pointer an AI's room question leaves.
  const pointer = about({
    id: "notification:pointer",
    kind: "notification",
    notificationType: "session.needs_you",
    title: "Needs you: Pod admin sidebar rebuild",
  });
  const roomQuestion = (
    id: string,
    content: string,
    roomPost: Record<string, unknown>
  ) => ({
    id,
    role: "assistant",
    authorType: "ai_agent",
    content,
    timestamp: "2026-12-06T21:47:00.000Z",
    metadata: { roomPost },
  });

  it("an AI's question in the work's conversation is shown, and answered by a reply posted to that room", () => {
    seen.signals = [pointer];
    seen.room = [
      {
        id: "m4",
        role: "user",
        authorType: "user",
        content: "Looking now",
        timestamp: "2026-12-06T21:48:00.000Z",
        metadata: null,
      },
      roomQuestion("m3", "Which sidebar order do we keep?", {
        kind: "question",
      }),
      roomQuestion("m2", "Already answered: the icon set", {
        kind: "question",
        answer: {
          messageId: "m2a",
          answeredBy: "u1",
          answeredAt: "2026-12-06T20:00:00.000Z",
          text: "Lucide",
        },
      }),
      roomQuestion("m1", "Withdrawn: the colour", {
        kind: "question",
        closed: { reason: "withdrawn", at: "2026-12-06T19:00:00.000Z" },
      }),
    ];
    const html = render(
      <NeedsYouSection sessionId={SESSION_ID} channelId={CHANNEL_ID} />
    );
    const seenText = text(html);
    expect(count(html, /data-owed-act="reply"/)).toBe(1);
    expect(seenText).toContain("The AI asks you:");
    expect(seenText).toContain("Which sidebar order do we keep?");
    expect(seenText).not.toContain("Already answered");
    expect(seenText).not.toContain("Withdrawn: the colour");
    noOtherApp(seenText);
    // The room panel's own read: one query key, one request.
    expect(calls).toContainEqual([
      "chat.getMessages",
      { threadId: CHANNEL_ID, limit: 30 },
    ]);

    seen.replyDraft = "Keep the current order";
    render(<NeedsYouSection sessionId={SESSION_ID} channelId={CHANNEL_ID} />);
    const send = buttons.find((b) => b.children === "Send reply")?.onPress;
    expect(send).toBeTypeOf("function");
    send!();
    // The door the phone and desktop composers post through: the pod records
    // the owner's reply as the answer to the newest open question.
    expect(calls).toContainEqual([
      "chat.sendMessage",
      { channelId: CHANNEL_ID, content: "Keep the current order" },
    ]);
  });

  it("a question older than the read is still answered by the reply", () => {
    seen.signals = [pointer];
    seen.room = [];
    const seenText = text(
      render(<NeedsYouSection sessionId={SESSION_ID} channelId={CHANNEL_ID} />)
    );
    expect(seenText).toContain(
      "The AI asked you a question in its conversation. Your reply answers it."
    );
    expect(buttons.some((b) => b.children === "Send reply")).toBe(true);
    noOtherApp(seenText);
  });

  it("a row about the work itself offers the work's own next move, through the page's move door", () => {
    seen.signals = [
      about({
        id: "review:s",
        kind: "session-review",
        title: "Pod admin sidebar rebuild",
      }),
    ];
    const picked: string[] = [];
    const html = render(
      <NeedsYouSection
        sessionId={SESSION_ID}
        nextMove={{
          move: { key: "close", door: "close", label: "Close", confirm: true },
          pending: null,
          onPick: (m) => picked.push(m.key),
        }}
      />
    );
    expect(count(html, /data-owed-act="move"/)).toBe(1);
    noOtherApp(text(html));
    const close = buttons.find((b) => b.children === "Close")?.onPress;
    expect(close).toBeTypeOf("function");
    close!();
    expect(picked).toEqual(["close"]);
  });

  it("a computer waiting in its own terminal says so, and sends nobody elsewhere", () => {
    seen.signals = [
      about({
        id: "permission:s",
        kind: "session-permission",
        title: "Pod admin sidebar rebuild",
        why: "Waiting for your permission",
      }),
    ];
    const html = render(<NeedsYouSection sessionId={SESSION_ID} />);
    expect(count(html, /data-owed-act="terminal"/)).toBe(1);
    const seenText = text(html);
    expect(seenText).toContain("in the terminal on the computer where it runs");
    noOtherApp(seenText);
  });
});

// Lane U2: the card for a session handed to an agent nobody runs said
// "answer it in the terminal" (it read as session-permission). It carries
// why its agent can't start and the session page's own fix door.
describe("Needs you — a session handed to an agent nobody runs", () => {
  const AGENT = "a0000000-0000-4000-8000-00000000000a";
  it("why its agent can't start, the agent, and its fix; never the terminal", () => {
    seen.signals = [
      {
        id: "permission:s",
        kind: "session-permission",
        waitKind: "agent_not_running",
        why: "Agent not running",
        notRunningAgent: { agentUserId: AGENT, name: "Claude" },
        title: "Pod admin sidebar rebuild",
        count: 1,
        groupKey: `session:${SESSION_ID}`,
        ageBucket: "recent",
        repeatCount: 1,
        occurredAt: "2026-12-06T21:47:12.099Z",
        category: "ai",
        target: { kind: "session", id: SESSION_ID },
        sessionTitle: "Pod admin sidebar rebuild",
      },
    ];
    seen.roster = [
      {
        agentUserId: AGENT,
        name: "Claude",
        canTakeYourWork: true,
        paused: false,
        live: false,
        computer: {
          agentUserId: "c0000000-0000-4000-8000-000000000001",
          name: "devbox",
        },
        wake: { state: "cant_wake", why: "wakes_off", how: null },
        allowedWork: ["code"],
      },
    ];
    try {
      const html = render(<NeedsYouSection sessionId={SESSION_ID} />);
      expect(count(html, /data-owed-act="start"/)).toBe(1);
      expect(count(html, /data-owed-act="terminal"/)).toBe(0);
      const seenText = text(html);
      expect(seenText).not.toContain("in the terminal");
      expect(seenText).toContain("Claude");
      // Why it can't start, and the door its fix names (the computer's
      // start card; this file's Button stub drops a link's href, the
      // session-run render test pins it).
      expect(seenText).toContain("Starting agents is off");
      expect(seenText).toContain("Open its computer");
      noOtherApp(seenText);
    } finally {
      seen.signals = [];
      seen.roster = [];
    }
  });
});

/** No card tells the reader to go act in another app. */
function noOtherApp(seenText: string) {
  expect(seenText).not.toMatch(/Relay|Synap app|Open in app/);
}

describe("Turning an ask down — on every mode; what it does is said in its sheet", () => {
  const SLOT = {
    count: 1,
    groupKey: null,
    ageBucket: "recent",
    repeatCount: 1,
    occurredAt: "2026-10-24T09:00:00.000Z",
    category: "ai",
    kind: "owed-slot",
    target: { kind: "session", id: SESSION_ID },
  };
  const modes: Array<[string, Ask | null]> = [
    ["confirm", { mode: "confirm", prompt: "Ship it on Friday?" }],
    ["choose", ASK as unknown as Ask],
    [
      "form",
      {
        mode: "form",
        form: { fields: [{ key: "seats", label: "Seats", type: "number" }] },
      },
    ],
    ["act", { mode: "act", steps: ["Rotate the key"] }],
    ["provide", { mode: "provide", provide: { kind: "secret", name: "KEY" } }],
    ["no ask", null],
  ];
  it.each(modes)(
    "%s: the way out is offered; the card keeps no standing line about it",
    (mode, ask) => {
      const [row] = reviewRows(
        [
          { ...SLOT, id: `owed:${mode}`, title: "Hand me the key", ask },
        ] as never,
        new Map()
      );
      if (row?.detail?.kind !== "ask") throw new Error("expected an ask row");
      const html = render(
        <AskAnswer
          slot={row.detail.slot}
          live={row.detail.slot}
          onSettled={() => {}}
          onClose={() => {}}
        />
      );
      // "Not now…" wherever the reason sheet opens; "Refuse…" only for a
      // secret (this table's provide). Beside an answer for confirm,
      // choose and form.
      const label = mode === "provide" ? ASK_COPY.refuse : ASK_COPY.notNow;
      expect(buttons.some((b) => b.children === `${label}…`)).toBe(true);
      if (["confirm", "choose", "form"].includes(mode)) {
        // …on the answer's own row.
        const row = html.slice(html.indexOf("data-ask-answer-row"));
        expect(row).toContain(`>${ASK_COPY.notNow}…<`);
      }
      // What turning it down does is the Refuse sheet's; the card says it
      // nowhere.
      expect(html).not.toContain("data-review-refusing");
      expect(text(html)).not.toContain(ASK_COPY.refuseConsequence);
      expect(text(html)).not.toContain(REQUEST_EN["ask.refuseConsequence"]);
      // Never the old "Reject" verb.
      expect(text(html)).not.toMatch(/\bReject\b/);
    }
  );

  it("in the story, an act's way out is the decision bar's — never inside Now", () => {
    const [row] = reviewRows(
      [
        {
          ...SLOT,
          id: "owed:story",
          title: "Rotate the key",
          ask: { mode: "act", steps: ["Rotate the key"] },
        },
      ] as never,
      new Map()
    );
    if (row?.detail?.kind !== "ask") throw new Error("expected an ask row");
    const html = render(
      <AskAnswer
        slot={row.detail.slot}
        live={row.detail.slot}
        onSettled={() => {}}
        onClose={() => {}}
        story={{ story: null, read: { status: "off" } }}
      />
    );
    const refuse = `>${ASK_COPY.notNow}…<`;
    const now = html.indexOf('data-story-node="now"');
    const bar = html.indexOf("data-review-decision");
    expect(now).toBeGreaterThanOrEqual(0);
    expect(bar).toBeGreaterThan(now);
    // Exactly one Refuse, and it stands in the bar, after Now (a story with
    // nothing to read is drawn flat: no timeline, founder 18 Nov 2026).
    expect(count(html, new RegExp(refuse))).toBe(1);
    expect(html.indexOf(refuse)).toBeGreaterThan(bar);
    expect(html.slice(now, bar)).not.toContain(refuse);
    // What turning it down does is the sheet's, not the bar's.
    expect(html.slice(bar)).not.toContain("data-review-refusing");
    expect(text(html)).not.toContain(ASK_COPY.refuseConsequence);
  });

  it("in the story, a confirm keeps Not now… on its answer row: no bar, no answer takes focus", () => {
    const [row] = reviewRows(
      [
        {
          ...SLOT,
          id: "owed:story-confirm",
          title: "Ship it on Friday?",
          ask: {
            mode: "confirm",
            prompt: "Ship it on Friday?",
            yes: { recommended: true },
          },
        },
      ] as never,
      new Map()
    );
    if (row?.detail?.kind !== "ask") throw new Error("expected an ask row");
    const html = render(
      <AskAnswer
        slot={row.detail.slot}
        live={row.detail.slot}
        onSettled={() => {}}
        onClose={() => {}}
        story={{ story: null, read: { status: "off" } }}
      />
    );
    expect(html).not.toContain("data-review-decision");
    const notNow = new RegExp(`>${ASK_COPY.notNow}…<`);
    expect(count(html, notNow)).toBe(1);
    expect(count(html.slice(html.indexOf("data-ask-answer-row")), notNow)).toBe(
      1
    );
    const yes = buttons.find((b) => b.children === "Yes") as
      { autoFocus?: boolean } | undefined;
    const no = buttons.find((b) => b.children === "No") as
      { autoFocus?: boolean } | undefined;
    // The drawer focuses the question; the answer is the next Tab stop.
    expect(yes?.autoFocus).toBeFalsy();
    expect(no?.autoFocus).toBeFalsy();
  });
});

/**
 * A SECRET asked for, as the decision (UX review M3): one sentence naming the
 * picked secret with ONE door to change it, how long, the verb beside
 * Refuse, then who can read it for how long.
 */
describe("SecretProvide — the secret ask as one decision", () => {
  const SLOT = {
    count: 1,
    groupKey: null,
    ageBucket: "recent",
    repeatCount: 1,
    occurredAt: "2026-10-24T09:00:00.000Z",
    category: "ai",
    kind: "owed-slot",
    target: { kind: "session", id: SESSION_ID },
  };
  const grant = {
    status: "will_grant",
    agentUserId: "a1",
    agentName: "Claude-code",
    minutes: 60,
    uses: "session",
  };
  const secretAsk = (secret: Record<string, unknown>) => {
    seen.provide = {
      kind: "secret",
      sessionId: SESSION_ID,
      expectedLabel: "Hand me the key",
      askFingerprint: "fp",
      secret: { name: "KEY", grant, ...secret },
    };
    const [row] = reviewRows(
      [
        {
          ...SLOT,
          id: "owed:secret",
          title: "Hand me the key",
          ask: { mode: "provide", provide: { kind: "secret", name: "KEY" } },
        },
      ] as never,
      new Map()
    );
    if (row?.detail?.kind !== "ask") throw new Error("expected an ask row");
    try {
      return render(
        <AskAnswer
          slot={row.detail.slot}
          live={row.detail.slot}
          onSettled={() => {}}
          onClose={() => {}}
        />
      );
    } finally {
      seen.provide = null;
    }
  };
  const KEY_ROW = { ref: "vault://k", name: "KEY", type: "api_key" };
  /** The one sentence: from its paragraph to the next tag that closes it. */
  const sentence = (html: string) => {
    const at = html.indexOf("data-secret-give");
    const p = html.indexOf("<p", at);
    return html.slice(p, html.indexOf("</p>", p));
  };

  it("one sentence: the picked secret, a Change door beside it, then who it goes to", () => {
    const html = secretAsk({ rows: [KEY_ROW] });
    const line = sentence(html);
    const name = line.indexOf(">KEY</strong>");
    const change = line.indexOf("data-secret-change");
    const agent = line.indexOf("Claude-code");
    expect(name).toBeGreaterThanOrEqual(0);
    expect(change).toBeGreaterThan(name);
    expect(agent).toBeGreaterThan(change);
    expect(text(line)).toContain(` · ${REQUEST_EN["secret.change"]} `);
    // The door is a real button that says whether the picker is open.
    expect(line).toMatch(
      /<button[^>]*data-secret-change=""[^>]*aria-expanded="false"/
    );
  });

  it("no purpose: the card says so and offers Ask what for, nothing inferred", () => {
    const seenText = text(secretAsk({ rows: [KEY_ROW] }));
    expect(seenText).toContain(ASK_COPY.provideNoPurpose);
    expect(
      buttons.some((b) => b.children === REQUEST_EN["secret.askWhatFor"])
    ).toBe(true);
  });

  it("a declared purpose is said in the sentence: what it does, and on what", () => {
    const html = secretAsk({
      rows: [KEY_ROW],
      purpose: {
        for: "Merging",
        tool: "GitHub tool",
        action: "merge",
        on: "o/r",
      },
    });
    const line = text(sentence(html));
    expect(line).toContain("merge");
    expect(line).toContain("o/r");
    expect(html).not.toContain("data-secret-no-purpose");
  });

  it("how long: this session (with its minutes) or one read, this session picked", () => {
    const html = secretAsk({ rows: [KEY_ROW] });
    const group = html.slice(
      html.indexOf(`aria-label="${REQUEST_EN["secret.howLong"]}"`)
    );
    const options = [
      ...group.matchAll(
        /<button[^>]*aria-pressed="(true|false)"[^>]*>(.*?)<\/button>/g
      ),
    ]
      .slice(0, 2)
      .map((m) => [m[1], text(m[2]!).trim()]);
    expect(options).toHaveLength(2);
    expect(options[0]![0]).toBe("true");
    expect(options[0]![1]).toContain("60");
    expect(options[1]).toEqual(["false", REQUEST_EN["secret.usesOnce"]]);
    // The verb names the pick; Refuse stands beside it.
    expect(
      buttons.some(
        (b) =>
          b.children ===
          createT("en", REQUEST_CATALOGS)("secret.giveSession", jobNoun("en"))
      )
    ).toBe(true);
    expect(buttons.some((b) => b.children === `${ASK_COPY.refuse}…`)).toBe(
      true
    );
    // Then one quiet line: who can read it, for how long.
    const note = text(html.slice(html.indexOf("data-secret-grant-note")));
    expect(note).toContain("Claude-code");
    expect(note).toContain("60");
  });

  it("no secrets in the vault: said, no verb to give, no door to change, Refuse stays", () => {
    const html = secretAsk({ rows: [] });
    expect(text(html)).toContain(REQUEST_EN["secret.none"]);
    expect(html).not.toContain("data-secret-change");
    expect(
      buttons.some(
        (b) =>
          typeof b.children === "string" &&
          b.children.startsWith(REQUEST_EN["secret.give"])
      )
    ).toBe(false);
    expect(buttons.some((b) => b.children === `${ASK_COPY.refuse}…`)).toBe(
      true
    );
  });
});

describe("A choose drawn as one recommendation (`presentation: recommendation`)", () => {
  const OPTIONS = [
    { label: "Ask someone else", value: "elsewhere" },
    {
      label: "Apply the safe change",
      value: "safe",
      recommended: true,
      description: "Nothing stored is touched",
    },
    {
      label: "Apply the bigger change",
      value: "bigger",
      caution: "Needs a sign-in",
    },
  ];
  const slotFor = (ask: Ask) => ({
    sessionId: SESSION_ID,
    label: "How do we make room?",
    sessionTitle: "Care",
    ask,
    why: null,
    claimedDone: false,
    blockedReason: "decision",
    owedSince: null,
    askerName: null,
    askCause: null,
  });
  const draw = (ask: Ask) => {
    const slot = slotFor(ask);
    return render(
      <AskAnswer
        slot={slot as never}
        live={slot as never}
        onSettled={() => {}}
        onClose={() => {}}
      />
    );
  };
  const RECOMMENDATION = {
    mode: "choose",
    presentation: "recommendation",
    options: OPTIONS,
  } as unknown as Ask;
  const rt = createT("en", REQUEST_CATALOGS);

  it("leads with the recommended option as the one primary action, the others folded", () => {
    const html = draw(RECOMMENDATION);
    // The lead: a primary button carrying the option's words, "Not now…"
    // on the same row, then its consequence under the row. The filled
    // button IS the recommendation: no chip says it.
    const lead = buttons.find((b) => b.children === "Apply the safe change") as
      { color?: string; variant?: string } | undefined;
    expect(lead).toMatchObject({ color: "primary" });
    expect(text(html)).toMatch(
      new RegExp(
        `Apply the safe change ${ASK_COPY.notNow}… Nothing stored is touched`
      )
    );
    expect(text(html)).not.toContain(ASK_COPY.recommended);
    const row = html.slice(
      html.indexOf("data-ask-lead-row"),
      html.indexOf("Nothing stored is touched")
    );
    expect(row).toContain(">Apply the safe change<");
    expect(row).toContain(`>${ASK_COPY.notNow}…<`);
    // No Note field: free text waits behind "Something else…".
    expect(text(html)).not.toContain(ASK_COPY.addNote);
    // No radio list: the choice is not drawn twice.
    expect(text(html)).not.toContain(rt("ask.chooseOne"));
    // The fold: one disclosure, counted, holding every other option and the
    // person's own answer, and never the lead.
    expect(count(html, /<details/)).toBe(1);
    const fold = html.slice(html.indexOf("<details"));
    expect(text(fold)).toContain(ASK_COPY.otherOptions(3));
    expect(text(fold)).toContain("Ask someone else");
    expect(text(fold)).toContain("Apply the bigger change");
    // The person's own answer is ONE quiet door; its field opens on a tap.
    expect(text(fold)).toContain(rt("ask.other"));
    expect(text(fold)).not.toContain(rt("ask.ownAnswer"));
    expect(fold).not.toContain("<textarea");
    expect(text(fold)).not.toContain("Apply the safe change");
    const other = buttons.find((b) => b.children === "Ask someone else") as
      { variant?: string } | undefined;
    expect(other).toMatchObject({ variant: "bordered" });
    // Refuse stays, said as a deferral.
    expect(buttons.some((b) => b.children === `${ASK_COPY.notNow}…`)).toBe(
      true
    );
    expect(buttons.some((b) => b.children === `${ASK_COPY.refuse}…`)).toBe(
      false
    );
  });

  it("the risky option shows its caution as a mark with its words", () => {
    const html = draw(RECOMMENDATION);
    // The words sit inside the mark (with its glyph), not beside it.
    expect(html).toMatch(
      /data-ask-caution[^>]*>(?:(?!<\/span><\/span>)[\s\S])*<svg(?:(?!<\/span><\/span>)[\s\S])*Needs a sign-in<\/span><\/span>/
    );
  });

  it("pressing the lead answers with that option, through the one answer door", () => {
    draw(RECOMMENDATION);
    const lead = buttons.find((b) => b.children === "Apply the safe change");
    calls.length = 0;
    lead!.onPress!();
    expect(calls).toEqual([
      [
        "focusSessions.answerOutput",
        {
          sessionId: SESSION_ID,
          expectedLabel: "How do we make room?",
          askVersion: 1,
          value: {
            type: "chip",
            chip: {
              label: "Apply the safe change",
              value: "safe",
              recommended: true,
              description: "Nothing stored is touched",
            },
          },
          askFingerprint: askFingerprint(RECOMMENDATION),
        },
      ],
    ]);
  });

  it("pressing a folded option answers with it", () => {
    draw(RECOMMENDATION);
    calls.length = 0;
    buttons.find((b) => b.children === "Apply the bigger change")!.onPress!();
    expect(calls[0]?.[1]).toMatchObject({
      value: { type: "chip", chip: { value: "bigger" } },
    });
  });

  it("the keyboard meets the lead, Not now, Other options, then the conversation, in that order", () => {
    const html = draw(RECOMMENDATION);
    const at = (needle: string) => html.indexOf(needle);
    const order = [
      at(">Apply the safe change<"),
      at(`>${ASK_COPY.notNow}…<`),
      at("<summary"),
      at("data-ask-conversation"),
    ];
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // On a page of several cards, no card takes focus by itself.
    const lead = buttons.find((b) => b.children === "Apply the safe change") as
      { autoFocus?: boolean } | undefined;
    expect(lead?.autoFocus).toBeFalsy();
  });

  it("no 'Message the AI': the conversation is one plain door, no fold around it alone", () => {
    const html = draw(RECOMMENDATION);
    expect(text(html)).not.toContain("Message the AI");
    expect(text(html)).not.toContain(rt("story.depth"));
    const door = html.slice(html.indexOf("data-ask-conversation"));
    expect(text(door)).toContain(rt("ask.openConversation"));
    expect(count(html, new RegExp(rt("ask.openConversation")))).toBe(1);
    // The why carries no label.
    expect(text(html)).not.toContain(ASK_COPY.whyHeading);
  });

  it("in Review's story: Not now stays on the lead's row, no bar is drawn", () => {
    const slot = slotFor(RECOMMENDATION);
    const html = render(
      <AskAnswer
        slot={slot as never}
        live={slot as never}
        onSettled={() => {}}
        onClose={() => {}}
        story={{ story: null, read: { status: "off" } }}
      />
    );
    expect(html).not.toContain("data-review-decision");
    const row = html.slice(
      html.indexOf("data-ask-lead-row"),
      html.indexOf("Nothing stored is touched")
    );
    const notNow = new RegExp(`>${ASK_COPY.notNow}…<`);
    expect(count(row, notNow)).toBe(1);
    expect(count(html, notNow)).toBe(1);
    const lead = buttons.find((b) => b.children === "Apply the safe change") as
      { autoFocus?: boolean } | undefined;
    expect(lead?.autoFocus).toBeFalsy();
  });

  it("without the field, the radio list: no fold, no note, Send answer and Not now… on one row", () => {
    const html = draw({ mode: "choose", options: OPTIONS } as unknown as Ask);
    expect(text(html)).toContain(rt("ask.chooseOne"));
    expect(count(html, /<details/)).toBe(0);
    const row = html.slice(html.indexOf("data-ask-answer-row"));
    expect(row).toMatch(
      new RegExp(`>Send answer<[\\s\\S]*>${ASK_COPY.notNow}…<`)
    );
    // No note field rides with the pick.
    expect(text(html)).not.toContain("Add details");
    // The caution is carried on the list too.
    expect(text(html)).toContain("Needs a sign-in");
  });
});

describe('"More about this request" — only for what the ask carries, and it opens (founder, 13 Dec 2026)', () => {
  const rt = createT("en", REQUEST_CATALOGS);
  const STORY = { story: null, read: { status: "off" } } as const;
  const slotFor = (ask: Ask) => ({
    sessionId: SESSION_ID,
    label: "Ship it on Friday?",
    sessionTitle: "Launch plan",
    ask,
    why: null,
    claimedDone: false,
    blockedReason: "decision",
    owedSince: null,
    askerName: null,
    askCause: null,
  });
  const CONFIRM = { mode: "confirm", prompt: "Ship it on Friday?" } as Ask;
  const LOOKED_AT = {
    ...CONFIRM,
    lookedAt: [
      {
        kind: "document",
        id: "d0000000-0000-4000-8000-000000000001",
        title: "Launch brief",
      },
    ],
  } as unknown as Ask;
  const SECRET = {
    mode: "provide",
    provide: { kind: "secret", name: "KEY" },
  } as unknown as Ask;
  const draw = (ask: Ask, layout: "story" | "alone", showTalk = false) => {
    const slot = slotFor(ask);
    return render(
      <AskAnswer
        slot={slot as never}
        live={slot as never}
        onSettled={() => {}}
        onClose={() => {}}
        // Off by default: what is left is what the ask itself carries.
        showTalk={showTalk}
        {...(layout === "story" ? { story: STORY } : {})}
      />
    );
  };
  const drawSecret = (purpose: Record<string, unknown> | undefined) => {
    seen.provide = {
      kind: "secret",
      sessionId: SESSION_ID,
      expectedLabel: "Ship it on Friday?",
      askFingerprint: "fp",
      secret: {
        name: "KEY",
        rows: [{ ref: "vault://k", name: "KEY", type: "api_key" }],
        grant: {
          status: "will_grant",
          agentUserId: "a1",
          agentName: "Claude-code",
          minutes: 60,
          uses: "session",
        },
        ...(purpose ? { purpose } : {}),
      },
    };
    try {
      return draw(SECRET, "story");
    } finally {
      seen.provide = null;
    }
  };
  const hasFold = (html: string) =>
    html.includes("data-story-depth") || text(html).includes(rt("story.depth"));
  /** The panel the fold opens: its `hidden` attribute and its classes. */
  const panel = (html: string) => {
    const depth = html.slice(html.indexOf("data-story-depth"));
    const m = depth.match(/<div id="[^"]+"( hidden="")?[^>]*class="([^"]*)"/);
    if (!m) throw new Error("no fold panel drawn");
    return { hidden: !!m[1], classes: m[2]!.split(/\s+/) };
  };

  it.each(["story", "alone"] as const)(
    "%s: nothing behind it, no fold",
    (layout) => {
      expect(hasFold(draw(CONFIRM, layout))).toBe(false);
    }
  );

  it.each(["story", "alone"] as const)(
    "%s: one looked-at item, the fold holds it, closed until pressed",
    (layout) => {
      const html = draw(LOOKED_AT, layout);
      expect(hasFold(html)).toBe(true);
      const depth = html.slice(html.indexOf("data-story-depth"));
      expect(text(depth)).toContain(rt("story.depth"));
      expect(text(depth)).toContain("Launch brief");
      // Closed: hidden for real. A `flex` class would beat the attribute and
      // show the panel while closed, so pressing the fold would open nothing.
      const closed = panel(html);
      expect(closed.hidden).toBe(true);
      expect(closed.classes).toContain("hidden");
      expect(closed.classes).not.toContain("flex");
    }
  );

  it.each(["story", "alone"] as const)(
    "%s: only the conversation door, no fold: the door is a plain link in its place",
    (layout) => {
      const html = draw(CONFIRM, layout, true);
      expect(hasFold(html)).toBe(false);
      const door = html.slice(html.indexOf("data-ask-conversation"));
      expect(html).toContain("data-ask-conversation");
      expect(door).toMatch(
        new RegExp(
          `<a href="/open/session/${SESSION_ID}"[^>]*>${rt("ask.openConversation")}`
        )
      );
      expect(count(html, new RegExp(rt("ask.openConversation")))).toBe(1);
    }
  );

  it.each(["story", "alone"] as const)(
    "%s: looked-at items and the door, the fold holds both",
    (layout) => {
      const html = draw(LOOKED_AT, layout, true);
      expect(hasFold(html)).toBe(true);
      const depth = html.slice(html.indexOf("data-story-depth"));
      expect(text(depth)).toContain("Launch brief");
      expect(depth).toContain("data-ask-conversation");
      expect(count(html, new RegExp(rt("ask.openConversation")))).toBe(1);
    }
  );

  it("story: a secret that declared no purpose, and nothing else, draws no fold", () => {
    const html = drawSecret(undefined);
    // The secret's own card is drawn (the test is not of an empty page).
    expect(html).toContain("data-secret-give");
    expect(hasFold(html)).toBe(false);
  });

  it("story: a secret with a declared purpose keeps the fold, holding what was declared", () => {
    const html = drawSecret({ for: "Merging", tool: "GitHub tool" });
    expect(hasFold(html)).toBe(true);
    const depth = html.slice(html.indexOf("data-story-depth"));
    expect(depth).toContain("data-secret-facts");
    expect(text(depth)).toContain("Merging");
  });
});
/** A create whose twin is a record: only the person's choice applies it. */
const twinData = {
  duplicateCheck: {
    status: "possible",
    subject: "entity",
    candidates: [
      {
        ref: "record",
        id: "ent-ada",
        kind: "person",
        title: "Ada Lovelace",
        why: "same_name",
      },
    ],
  },
};

describe("the hand-back card (decision 79eb0b7b): what the agent handed back leads", () => {
  it("draws what it did, the picture, the other refs as doors, the question and what the answer moves, in that order", () => {
    seen.signals = [handBack, owedHere];
    const html = render(<HandBackCard sessionId={SESSION_ID} />);
    const seenText = text(html);
    expect(html).toContain("data-hand-back");
    // The picture: the first ref, through the media door, read once.
    expect(calls).toContainEqual([
      "entities.get",
      { id: "e0000000-0000-4000-8000-0000000000aa" },
    ]);
    expect(html).toContain('data-media="doc-sheet"');
    // The other ref is a door to its own page.
    expect(html).toMatch(
      /<a [^>]*href="[^"]*d0000000-0000-4000-8000-0000000000bb[^"]*"[^>]*>Test page<\/a>/
    );
    const order = [
      html.indexOf("Drew the seven states"),
      html.indexOf('data-media="doc-sheet"'),
      html.indexOf("Test page"),
      html.indexOf("Are the seven states readable at 34 px?"),
      html.indexOf("The redraw of the states that do not hold"),
    ];
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // Only the hand-back: the session's other question stays in Needs you.
    expect(seenText).not.toContain("Which day do we ship?");
  });

  it("Needs you leaves the hand-back's question out, so it is drawn once", () => {
    seen.signals = [handBack, owedHere];
    const seenText = text(render(<NeedsYouSection sessionId={SESSION_ID} />));
    expect(seenText).toContain("Which day do we ship?");
    expect(seenText).not.toContain("Are the seven states readable at 34 px?");
    expect(seenText).toContain("1 waiting on you");
  });

  it("is omitted when no question carries a hand-back; Needs you is as before", () => {
    seen.signals = [owedHere];
    expect(render(<HandBackCard sessionId={SESSION_ID} />)).toBe("");
    expect(text(render(<NeedsYouSection sessionId={SESSION_ID} />))).toContain(
      "Which day do we ship?"
    );
  });
});

describe("an ask's conversation on the session page is its room, opened beside (founder, 18 Dec 2026)", () => {
  const ROOM = "6f1c2c1e-0000-4000-8000-0000000000c2";
  const toRoom = new RegExp(
    `<a [^>]*href="/open/channel/${ROOM}"[^>]*>Open the conversation</a>`
  );
  const toSession = new RegExp(
    `<a [^>]*href="/open/session/${SESSION_ID}"[^>]*>Open the conversation`
  );

  it("Needs you: the door leads to the session's room, never back to the session page", () => {
    seen.signals = [owedHere];
    const html = render(
      <NeedsYouSection sessionId={SESSION_ID} channelId={ROOM} />
    );
    expect(html).toMatch(toRoom);
    expect(html).not.toMatch(toSession);
  });

  it("the hand-back card: the door leads to the session's room", () => {
    seen.signals = [handBack, owedHere];
    const html = render(
      <HandBackCard sessionId={SESSION_ID} channelId={ROOM} />
    );
    expect(html).toMatch(toRoom);
    expect(html).not.toMatch(toSession);
  });
});
