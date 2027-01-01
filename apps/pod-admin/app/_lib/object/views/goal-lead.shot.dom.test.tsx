// @vitest-environment jsdom
/**
 * The goal page with its lead's latest word, drawn for the screenshot harness
 * (`app/_lib/__shots__`): a normal update, a question with two choices, nobody
 * in charge, a first day, a very long update, a line just sent and one that
 * failed; then the first two in French. Fixtures only, made-up names.
 *
 * Each draw asserts what the design promised: the lead's words come before
 * "Done when", who receives a line is said before Send, no raw id or machine
 * word on the page, at most one filled button.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { useEffect, useRef } from "react";

const h = vi.hoisted(() => ({
  /** What `sendLine.send` does for the shot being drawn. */
  send: null as null | ((input: unknown) => Promise<unknown>),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/open/track/goal",
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("../../../../lib/trpc", async () => {
  const mock = await import("../../__shots__/mock-trpc");
  const base = mock.trpc as Record<string, Record<string, unknown>>;
  // The harness's mutations do nothing; a line that is sent must answer.
  const sendLine = new Proxy(base["sendLine"]!, {
    get: (target, key) =>
      key === "send"
        ? {
            useMutation: () => ({
              isPending: false,
              mutateAsync: async (input: unknown) => {
                if (!h.send) throw new Error("no send stub");
                return h.send(input);
              },
            }),
          }
        : target[key as string],
  });
  const trpc = new Proxy(base, {
    get: (target, key) =>
      key === "sendLine" ? sendLine : target[key as string],
  });
  return { trpc };
});
vi.mock("../use-reauth", () => ({ useReauthOnUnauthorized: () => undefined }));

import { ConsoleLocaleProvider } from "../../../../lib/i18n/locale-provider";
import { reads } from "../../__shots__/mock-trpc";
import { renderShot } from "../../__shots__/shot-harness";
import { ObjectPage } from "../object-page";
import { GoalObject } from "./goal-object";
import { en as LEAD, fr as LEAD_FR } from "./goal-lead-copy";
import { en as WORK, fr as WORK_FR } from "./goal-work-copy";
import type { ObjectFrame } from "./object-frame";

const GOAL = "8ee85334-618c-4b5f-b918-7478337ee227";
const PROJECT = "d4b84ad8-6fbe-4c09-9cee-5715be1637d9";
const ME = "11111111-1111-4111-8111-111111111111";
const ROOM = "5b1c2c1e-0000-4000-8000-0000000000aa";

const FRAME: ObjectFrame = {
  loading: (label) => <p>{label}</p>,
  failure: ({ failure }) => <p>{failure.title}</p>,
  object: (props) => <ObjectPage {...props} />,
};

// The markdown renderer loads on demand: loaded once, so a draw finds it ready.
beforeAll(async () => {
  await import("../content/markdown-view");
}, 60_000);

const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000);

const LEAD_SESSION = {
  sessionId: "6f1c2c1e-0000-4000-8000-000000000001",
  title: "Writer",
  channelId: null,
  status: "active",
};

const agent = (id: string, content: string, over: object = {}) => ({
  id,
  role: "assistant",
  authorType: "ai_agent",
  content,
  timestamp: minutesAgo(25),
  ...over,
});

const NAME = "Sample client: new website";
const NAME_90 =
  "Sample client: relaunch the website, move the shop and rewrite every product page by March";

const check = (key: string, statement: string, over: object = {}) => ({
  key,
  statement,
  check: { kind: "judge" as const },
  acceptance: null,
  mark: "not_started" as const,
  acceptanceState: null,
  meaning: "judged" as const,
  currentValue: null,
  claim: null,
  servedBy: [],
  ...over,
});

const row = (id: string, title: string) => ({
  id,
  status: "active",
  title,
  unitFacts: { owedFromYou: 0, pendingDecisions: 0 },
  holder: { status: "ok", holder: { waitKind: null } },
});

interface Case {
  name?: string;
  lead?: typeof LEAD_SESSION | null;
  /** `chat.getMessages`, newest first; a goal with no room yet: null. */
  room?: object[] | null;
  preview?: object;
  sessions?: ReturnType<typeof row>[];
}

function page(c: Case) {
  const room = c.room === undefined ? [] : c.room;
  return reads()
    .ok("tracks.get", {
      id: GOAL,
      projectId: PROJECT,
      name: c.name ?? NAME,
      status: "active",
      verdict: null,
      verdictReason: null,
      direction: "Deliver one job until the client has accepted all of it.",
      endState: "Sample client has accepted everything we promised.",
      criteria: [
        check("contract", "The contract is signed.", { mark: "met" }),
        check("delivered", "3 deliverables of this project are accepted."),
        check("confirmed", "The client confirmed in writing."),
      ],
      dropConditions: [],
      workKind: "commission",
      uncertainty: "complicated",
      kindConfirmedBy: ME,
      inReview: false,
      waitingOn: [],
      participants: [
        { id: "p", principalKind: "person", principalId: ME, role: "owner" },
      ],
      periodReading: null,
      movedAt: null,
      conversationId: room === null ? null : ROOM,
      lead: c.lead ?? null,
    } as never)
    .ok("users.me", { id: ME, locale: "en" } as never)
    .ok("projects.get", {
      project: { id: PROJECT, name: "Sample client", workspaceId: null },
      pillars: [],
    })
    .ok("projects.outputs", { items: [], nextCursor: null, truncated: false })
    .ok("lifecycle.statusOf", [])
    .ok("focusSessions.list", (c.sessions ?? []) as never)
    .ok("tracks.moveState", { undo: "no", undoUntil: null, pausedWorkers: [] })
    .ok("tracks.criterionPlaybooks", { playbooks: [], subjectId: null })
    .ok("profiles.getEffectiveRenderers", {
      attached: { "entity-detail": null, "entity-card": null },
    })
    .ok("renderers.status", { bundle: null, defaults: {}, installed: [] })
    .ok("workspaces.list", [])
    .ok("chat.getMessages", { messages: room ?? [], hasMore: false } as never)
    .ok("sendLine.preview", (c.preview ?? { holder: null }) as never);
}

const BY_LEAD = {
  holder: { kind: "session", title: LEAD_SESSION.title },
} as const;

/** Types a line into the composer and presses its button, as a person would. */
function Presses({
  line,
  button,
  children,
}: {
  line: string;
  button: string;
  children: React.ReactNode;
}) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let alive = true;
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    void (async () => {
      let box = host.current?.querySelector("textarea");
      for (let i = 0; i < 20 && !box; i++) {
        await wait(10);
        box = host.current?.querySelector("textarea");
      }
      if (!alive || !box) return;
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value"
      )!.set!.call(box, line);
      box.dispatchEvent(new Event("input", { bubbles: true }));
      await wait(20);
      const send = [...host.current!.querySelectorAll("button")].find(
        (b) => b.textContent?.trim() === button
      );
      send?.focus();
      send?.click();
    })();
    return () => {
      alive = false;
    };
  }, [line, button]);
  return <div ref={host}>{children}</div>;
}

const NORMAL = [
  agent(
    "a1",
    [
      "I finished the first pass of the home page and sent the copy to Sample client for a read.",
      "",
      "**Nothing is blocking us. The shop pages come next.**",
      "",
      "- Home page copy: written and waiting for the client",
      "- Pricing page: drafted, numbers still to confirm",
      "- Contact form: tested, works",
    ].join("\n")
  ),
  agent("a0", "Started on the home page.", { timestamp: minutesAgo(300) }),
];

const QUESTION = [
  agent(
    "q1",
    [
      "Which launch date do you prefer?",
      "",
      "- **Friday 8 January**: earlier, but the shop pages ship a week after",
      "- **Monday 11 January**: everything ships together",
    ].join("\n"),
    { metadata: { roomPost: { kind: "question" } } }
  ),
];

const LONG = [
  agent(
    "l1",
    Array.from(
      { length: 7 },
      (_, i) =>
        `**Step ${i + 1}.** ` +
        "I went through every product page of the old shop, compared each title and description with the new template, and noted what must be rewritten before the client can read it. ".repeat(
          2
        ) +
        `https://example.com/a/very/long/address/that/does/not/break/anywhere/at/all/page-${i + 1}`
    ).join("\n\n")
  ),
];

const SESSIONS = [
  row("s1", "Draft the proposal"),
  row("s2", "Check the prices"),
  row("s3", "Prepare the call"),
];

interface Shot {
  state: string;
  case: Case;
  locale?: "en" | "fr";
  send?: () => Promise<unknown>;
  press?: { line: string; button: string };
  /** The lead's words, when the state has some: they come before "Done when". */
  words?: string;
  shows: string[];
  height?: number;
}

const FR_SHOTS = new Set(["normal", "question"]);

const shots: Shot[] = [
  {
    state: "normal",
    case: { lead: LEAD_SESSION, room: NORMAL, preview: BY_LEAD },
    words: "Nothing is blocking us",
    shows: ["Nothing is blocking us", "Pricing page: drafted"],
  },
  {
    state: "question",
    case: {
      lead: LEAD_SESSION,
      room: QUESTION,
      preview: { ...BY_LEAD, question: { id: "q1", kind: "question" } },
    },
    words: "Which launch date do you prefer?",
    shows: ["Which launch date do you prefer?", "Friday 8 January"],
  },
  {
    state: "nobody-leads",
    case: {
      room: [agent("a1", "I started the proposal and I need a few numbers.")],
      sessions: SESSIONS,
    },
    words: "I started the proposal",
    shows: [LEAD["goal.lead.nobody"], LEAD["goal.lead.charge"]],
  },
  {
    state: "first-day",
    case: { room: null },
    shows: [LEAD["goal.lead.empty"]],
  },
  {
    state: "long",
    case: { name: NAME_90, lead: LEAD_SESSION, room: LONG, preview: BY_LEAD },
    words: "Step 1.",
    shows: ["Step 1.", LEAD["goal.lead.readAll"]],
    height: 1800,
  },
  {
    state: "sent",
    case: { lead: LEAD_SESSION, room: NORMAL, preview: BY_LEAD },
    send: async () => ({ messageId: "m-new", delivery: "woken" }),
    press: {
      line: "Good. Please book the call with Sample client for Thursday.",
      button: LEAD["goal.lead.send"],
    },
    shows: [LEAD["goal.lead.sent.woken"]],
  },
  {
    state: "failed",
    case: { lead: LEAD_SESSION, room: NORMAL, preview: BY_LEAD },
    send: async () => {
      throw new Error("The pod did not answer.");
    },
    press: {
      line: "Good. Please book the call with Sample client for Thursday.",
      button: LEAD["goal.lead.send"],
    },
    shows: [LEAD["goal.lead.sendFailed"]],
  },
];

const SNAKE = /\b[a-z]+_[a-z_]+\b/;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const MACHINE = /\b(undefined|null|NaN)\b|\[object|ai_agent|clientRequestId/;

function check_(html: string, s: Shot, locale: "en" | "fr") {
  const doc = document.createElement("div");
  doc.innerHTML = html;
  const text = doc.textContent ?? "";
  const doneWhen = (locale === "fr" ? WORK_FR : WORK)["goal.doneWhen.title"];
  const lead = doc.querySelector('[data-testid="goal-lead"]');
  expect(lead, "the lead's block is drawn").not.toBeNull();
  // The lead's words come before "Done when".
  if (s.words) {
    expect(text.indexOf(s.words)).toBeGreaterThan(-1);
    expect(text.indexOf(s.words)).toBeLessThan(text.indexOf(doneWhen));
  }
  expect(text.indexOf(doneWhen)).toBeGreaterThan(-1);
  // Who receives a line is said before Send (DOM order, in the same block).
  const to = doc.querySelector('[data-testid="goal-lead-to"]');
  expect(to, "who will receive the line is said").not.toBeNull();
  const buttons = [...lead!.querySelectorAll("button")];
  const sendWord = (locale === "fr" ? LEAD_FR : LEAD)["goal.lead.send"];
  const answerWord = (locale === "fr" ? LEAD_FR : LEAD)["goal.lead.answer"];
  const send = buttons.find((b) =>
    [sendWord, answerWord].includes(b.textContent?.trim() ?? "")
  );
  expect(send, "the composer has its button").toBeDefined();
  expect(
    to!.compareDocumentPosition(send!) & Node.DOCUMENT_POSITION_FOLLOWING
  ).toBeTruthy();
  // No raw id or machine word.
  expect(text).not.toMatch(UUID);
  expect(text).not.toMatch(MACHINE);
  expect(text).not.toMatch(SNAKE);
  // One primary action: at most one filled button on the page.
  const filled = [...doc.querySelectorAll("button")].filter((b) =>
    /(^|\s)bg-primary(\s|$)/.test(b.className)
  );
  expect(filled.length).toBeLessThanOrEqual(1);
}

describe("the goal page with its lead's word, shots", () => {
  it("the long name is 90 characters", () => {
    expect(NAME_90).toHaveLength(90);
  });

  for (const locale of ["en", "fr"] as const) {
    for (const s of shots) {
      if (locale === "fr" && !FR_SHOTS.has(s.state)) continue;
      for (const width of [1440, 390]) {
        it(`draws ${s.state} in ${locale} at ${width}`, async () => {
          h.send = s.send ?? null;
          const r = page(s.case).ok("users.me", {
            id: ME,
            locale,
          } as never);
          const goal = <GoalObject id={GOAL} frame={FRAME} />;
          const html = await renderShot({
            screen: "goal-lead",
            state: locale === "fr" ? `${s.state}-fr` : s.state,
            width,
            height: s.height ?? 1400,
            locale,
            reads: r,
            element: (
              <ConsoleLocaleProvider>
                {s.press ? (
                  <Presses line={s.press.line} button={s.press.button}>
                    {goal}
                  </Presses>
                ) : (
                  goal
                )}
              </ConsoleLocaleProvider>
            ),
            shows:
              locale === "fr"
                ? [LEAD_FR["goal.lead.title"], s.words ?? ""]
                : s.shows,
          });
          check_(html, s, locale);
        });
      }
    }
  }
});
