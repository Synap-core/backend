// @vitest-environment jsdom
/**
 * The Requests page by job, drawn for the screenshot harness (the readme in
 * `app/_lib/__shots__`) on a queue shaped like the real one: 99 requests from
 * 21 sessions, 144 questions, one deletion of four kinds, one long request.
 * Every name is made up. Without `SHOTS_OUT` it still proves what each state
 * says, and writes no file.
 *
 * The real page, rows and answer controls; stood in: the pod's reads, and the
 * approve door, which refuses two requests and ends one as no longer needed.
 * The console's menu is not drawn: its width is kept empty on a wide window,
 * so the page is as wide as a person sees it.
 */
import { describe, it, vi } from "vitest";
import { useEffect, type ReactNode } from "react";

const h = vi.hoisted(() => ({
  search: "",
  /** Id → what the pod answers instead of yes. */
  answers: new Map<string, object>(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/review",
  useSearchParams: () => new URLSearchParams(h.search),
}));
vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: ReactNode;
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("../../../../lib/trpc", async () => {
  const mock = await import("../../../_lib/__shots__/mock-trpc");
  return { trpc: mock.trpc };
});
vi.mock("../../../_lib/presence/use-approve", () => ({
  useBatchApproveProposals: () => ({
    isPending: false,
    mutateAsync: async (input: { proposalIds: string[] }) => ({
      results: input.proposalIds.map((proposalId) => ({
        proposalId,
        success: true,
        ...h.answers.get(proposalId),
      })),
    }),
  }),
}));

// Its door is three names deep, which the harness's client does not answer.
vi.mock("../../../_lib/access/use-allow-request", () => ({
  useAllowRequestFromRow: () => ({ busyId: null, allow: async () => "done" }),
}));

import { DEFAULT_PRESENCE_SENSITIVITY } from "@synap-core/types/presence";
import { reads } from "../../../_lib/__shots__/mock-trpc";
import { renderShot } from "../../../_lib/__shots__/shot-harness";
import type { WaitingRequest } from "./request-signals";
import type { ReviewSignal } from "./review-rows";
import { ReviewPage } from "./review-page";
import {
  NOTES_JOB,
  question,
  realQuestions,
  realRequests,
  requestId,
  signalsOf,
} from "./review-queue.fixture";

const HOUR = 3_600_000;
const ago = (hours: number) => new Date(Date.now() - hours * HOUR);

/** One field a request changes, as the pod lists it. */
const change = (key: string, before: unknown, after: unknown) => ({
  path: `properties.${key}`,
  label: key,
  operation: "update",
  before,
  after,
});
const update = (
  kind: string,
  name: string,
  fields: Array<[key: string, before: unknown, after: unknown]>
) => {
  const data = {
    properties: Object.fromEntries(
      fields.map(([key, , after]) => [key, after])
    ),
  };
  return {
    proposalType: "update",
    targetProfileSlug: kind,
    targetName: name,
    data: { data },
    request: { data },
    review: { changes: fields.map((f) => change(...f)) },
  };
};

/** What each job asks, by its place in the fixture's 21 sessions. */
const JOBS: Array<{
  title: string;
  agent: string;
  ask: (i: number) => Partial<WaitingRequest>;
}> = [
  {
    title: NOTES_JOB,
    agent: "Notes agent",
    ask: (i) => ({ targetName: `Point ${i + 1} from the call` }),
  },
  {
    title: "Security review of the website",
    agent: "Security agent",
    ask: (i) =>
      update("task", `Check ${i + 1} of the website`, [
        ["status", "open", "done"],
      ]),
  },
  {
    title: "Clean up the supplier list",
    agent: "Records agent",
    ask: (i) =>
      update("supplier", `Supplier ${i + 1}`, [
        ["phone", "05 00 00 00 00", `05 56 00 00 ${10 + i}`],
        ["city", null, "Bordeaux"],
        ["paymentTerms", "30 days", "45 days"],
      ]),
  },
  {
    title: "Weekly check of open tasks",
    agent: "Planning agent",
    ask: (i) =>
      update("task", `Task ${i + 1}`, [
        ["dueDate", "2026-12-20", "2027-01-08"],
      ]),
  },
];
const LATER_JOBS = [
  "Prepare the spring catalogue",
  "Publish the booking page",
  "Sort the photo library",
  "Update the price list",
  "Remove the old newsletter",
  "Plan the January visits",
  "Tidy the contact cards",
  "Write down how we launch",
  "Check the delivery dates",
  "Translate the welcome email",
  "Rename the album covers",
  "Compare two printers",
  "Follow up on an invoice",
  "File the meeting notes",
  "Correct an address",
  "Archive a finished project",
  "Rewrite the opening hours",
];
/** The deletion of four kinds: four requests of one job (the ninth). */
const DELETION_JOB = 8;
const GONE_KINDS = ["note", "task", "person", "event"];
const LONG_REQUEST = 46;
const ACCESS_REQUEST = 97;
/** Changed since it was read; its page deleted; no longer needed. */
const REFUSED = [30, 16];
const NOT_NEEDED = 40;

function pictureRequests(): WaitingRequest[] {
  const seen = new Map<string, number>();
  const order: string[] = [];
  return realRequests().map((r, n) => {
    const session = r.sessionId!;
    if (!order.includes(session)) order.push(session);
    const s = order.indexOf(session);
    const i = seen.get(session) ?? 0;
    seen.set(session, i + 1);
    const known = JOBS[s];
    const title = known?.title ?? LATER_JOBS[s - JOBS.length]!;
    const ask: Partial<WaitingRequest> =
      s === DELETION_JOB
        ? {
            proposalType: "delete",
            targetProfileSlug: GONE_KINDS[i],
            targetName: `Old newsletter ${GONE_KINDS[i]}`,
            revertable: false,
            review: {
              removal: {
                name: `Old newsletter ${GONE_KINDS[i]}`,
                kind: GONE_KINDS[i],
                recoverable: false,
              },
            },
          }
        : (known?.ask(i) ?? {
            proposalType: "create",
            revertable: true,
            targetProfileSlug: i % 2 === 0 ? "note" : "task",
            targetName: `${title}, part ${i + 1}`,
          });
    return {
      ...r,
      targetId: r.id,
      revertable: true,
      ...ask,
      sessionGoal: title,
      agentUserId: "eeeeeeee-0000-4000-8000-000000000001",
      agentActorName: known?.agent ?? "Office agent",
      createdAt: ago(1 + n / 4),
      ...(n === LONG_REQUEST
        ? {
            proposalType: "update",
            targetType: "document",
            targetProfileSlug: null,
            targetName: "Spring catalogue, full text",
            listOmitted: { texts: ["data.content"] },
          }
        : {}),
      ...(n === ACCESS_REQUEST
        ? {
            targetName: "Let the booking app read contacts",
            class: "access",
            package: "access",
          }
        : {}),
    };
  });
}

const ASKED = [
  ["Which address should the reminders come from?", "Send booking reminders"],
  ["The printer offers two dates. Which one?", "Prepare the spring catalogue"],
  ["Should closed suppliers stay in the list?", "Clean up the supplier list"],
  ["Keep the old booking page online for a while?", "Publish the booking page"],
  ["Which photo opens the catalogue?", "Sort the photo library"],
  ["Who signs the January letter?", "Plan the January visits"],
  ["Is the new price list final?", "Update the price list"],
  ["Which language comes first?", "Translate the welcome email"],
  ["Do we answer on Sundays?", "Rewrite the opening hours"],
] as const;

function pictureQuestions(): ReviewSignal[] {
  return realQuestions().map((q, n) => {
    const [title, job] = ASKED[n % ASKED.length]!;
    const over = question(n, {
      ...q,
      title,
      sessionTitle: job,
      source: { ...q.source!, label: job },
      why: "The text is ready. I stopped here because the choice is yours.",
      by: {
        kind: "agent",
        id: "eeeeeeee-0000-4000-8000-000000000001",
        label: "Office agent",
      },
      occurredAt: ago(n < 9 ? 0.5 + n : 30 + n),
    });
    return {
      ...over,
      ask: {
        mode: "choose",
        prompt: title,
        options: [
          {
            label: "The first one",
            value: "first",
            description: "Everyone in the team sees the replies.",
          },
          {
            label: "The second one",
            value: "second",
            description: "Replies come to you only.",
          },
        ],
        allowOther: true,
      } as ReviewSignal["ask"],
    };
  });
}

function answered(requests: WaitingRequest[], questions: ReviewSignal[]) {
  return shared()
    .ok("signals.list", {
      page: {
        blocking: {
          rows: [...questions, ...signalsOf(requests)],
          hasMore: false,
          unreadable: [],
        },
      },
    } as never)
    .ok("proposals.list", {
      items: requests,
      pagination: { hasMore: false },
    } as never);
}
const shared = () =>
  reads()
    .ok("presence.sensitivity", {
      ...DEFAULT_PRESENCE_SENSITIVITY,
      mode: "report",
    } as never)
    .ok("projects.list", { items: [] } as never)
    .ok("workspaces.list", [] as never)
    .ok("signals.needsYou", { rows: {} } as never);

/**
 * Presses, in order, each once what it needs is drawn: a selector, or a
 * button's words. The next press waits for the page to change.
 */
function Pressed({
  steps,
  children,
}: {
  steps: readonly string[];
  children: ReactNode;
}) {
  useEffect(() => {
    let at = 0;
    const next = () => {
      const step = steps[at];
      if (step === undefined) return;
      const target = step.startsWith("[")
        ? document.querySelector<HTMLElement>(step)
        : [...document.querySelectorAll("button")].find(
            (b) => b.textContent === step
          );
      if (!target) return;
      at += 1;
      target.click();
    };
    const watch = new MutationObserver(next);
    watch.observe(document.body, { childList: true, subtree: true });
    next();
    return () => watch.disconnect();
  }, [steps]);
  return children;
}

const full = () => answered(pictureRequests(), pictureQuestions());
const STATES: Array<{
  state: string;
  reads: () => ReturnType<typeof reads>;
  press?: string[];
  search?: string;
  height?: { wide: number; phone: number };
  shows: string[];
}> = [
  {
    state: "home",
    reads: full,
    shows: [
      "Answer first",
      ASKED[0][0],
      NOTES_JOB,
      "Adds 14 notes.",
      "4 can’t be undone.",
      "135 more can wait",
      "Approve all 98",
    ],
  },
  {
    state: "job-open",
    reads: full,
    press: ["Read the 11"],
    height: { wide: 1700, phone: 2400 },
    shows: ["Clean up the supplier list", "Supplier 11", "Hide them"],
  },
  {
    state: "confirm",
    reads: full,
    press: ["[data-approve-all]"],
    shows: [
      "Approve 98 requests at once?",
      "What your yes does",
      "Deletes the event “Old newsletter event”",
      "9 questions stop a job",
      "135 questions can wait",
      "Spring catalogue, full text",
      "Can’t be undone:",
      "It gives access, so you decide it alone.",
    ],
  },
  {
    state: "result",
    reads: full,
    press: ["[data-approve-all]", "[data-sweep-go]"],
    shows: [
      "95 approved, 2 left out",
      "Someone changed this supplier after the request was made.",
      "was no longer needed",
      "Go on",
    ],
  },
  {
    state: "questions-only",
    reads: () => answered([], pictureQuestions()),
    shows: ["Answer first", ASKED[0][0], "135 more can wait"],
  },
  {
    state: "failed",
    reads: () => shared().failed("signals.list").failed("proposals.list"),
    shows: ["Couldn’t load what is waiting for you.", "Try again"],
  },
  {
    state: "half-loaded",
    reads: () =>
      // The signals still name the requests, as the pod's do.
      answered(pictureRequests(), pictureQuestions()).failed("proposals.list"),
    shows: ["The requests couldn’t be read.", "135 more can wait", ASKED[0][0]],
  },
];

describe("Requests by job, shots", () => {
  for (const width of [1440, 390])
    for (const s of STATES)
      it(`draws ${s.state} at ${width}`, async () => {
        const wide = width >= 1024;
        window.matchMedia = ((media: string) => ({
          matches:
            width >= Number(/min-width: (\d+)px/.exec(media)?.[1] ?? 1e9),
          media,
          onchange: null,
          // (The animation library's older names for the same.)
          addListener() {},
          removeListener() {},
          addEventListener() {},
          removeEventListener() {},
          dispatchEvent: () => false,
        })) as unknown as typeof window.matchMedia;
        h.search = s.search ?? "";
        h.answers = new Map<string, object>([
          [
            requestId(REFUSED[0]!),
            {
              success: false,
              error:
                "Someone changed this supplier after the request was made. Read it again first.",
            },
          ],
          [
            requestId(REFUSED[1]!),
            { success: false, error: "The record it changes was deleted." },
          ],
          [requestId(NOT_NEEDED), { effect: { applied: "none" } }],
        ]);
        const page = <ReviewPage viewer={{}} />;
        await renderShot({
          screen: "requests",
          state: s.state,
          width,
          height: wide ? (s.height?.wide ?? 1200) : (s.height?.phone ?? 1800),
          reads: s.reads(),
          element: (
            <div className={wide ? "pl-56" : undefined}>
              {s.press ? <Pressed steps={s.press}>{page}</Pressed> : page}
            </div>
          ),
          shows: s.shows,
        });
      }, 30_000);
});
