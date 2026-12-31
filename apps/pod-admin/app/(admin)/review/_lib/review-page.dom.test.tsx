// @vitest-environment jsdom
/**
 * The Requests page by job, in a real DOM, on a queue shaped like the real
 * one (`review-queue.fixture.ts`): both widths, every state, one approve of a
 * job, one approve of 300, and the addresses links still name.
 *
 * Stood in: the tRPC client, the approve door (it answers per request), the
 * media query, an ask's own controls (`ask-answer`, tested apart) and the
 * drawer's body (`review-drawer`, tested apart): here, which one opens.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { WaitingRequest } from "./request-signals";
import type { ReviewSignal } from "./review-rows";
import {
  NOTES_JOB,
  PROJECT,
  question,
  realQuestions,
  realRequests,
  request,
  requestId,
  sessionId,
  signalsOf,
} from "./review-queue.fixture";

interface Read {
  data?: unknown;
  isLoading?: boolean;
  isError?: boolean;
}
interface Sent {
  proposalIds: string[];
  expectedRevisions: Record<string, number>;
}
const h = vi.hoisted(() => ({
  search: "",
  wide: true,
  signals: {} as unknown,
  pending: {} as unknown,
  sent: [] as unknown[],
  asked: [] as Array<[string, unknown]>,
  refused: new Set<string>(),
  receipts: [] as string[],
  replaced: [] as string[],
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
vi.mock("next/navigation", () => ({
  usePathname: () => "/review",
  useRouter: () => ({
    push() {},
    replace: (href: string) => h.replaced.push(href),
  }),
  useSearchParams: () => new URLSearchParams(h.search),
}));
vi.mock("../../../../lib/use-media-query", () => ({
  SM_UP: "sm",
  LG_UP: "lg",
  useMediaQuery: () => h.wide,
}));
vi.mock("../../../_lib/receipt/decision-receipt-toast", () => ({
  showReceipt: (r: { title: string }) => h.receipts.push(r.title),
}));
vi.mock("../../../_lib/presence/use-sensitivity", () => ({
  usePodSensitivity: () => null,
}));
vi.mock("../../../_lib/presence/use-approve", () => ({
  useBatchApproveProposals: () => ({
    isPending: false,
    mutateAsync: async (input: Sent) => {
      h.sent.push(input);
      return {
        results: input.proposalIds.map((proposalId) =>
          h.refused.has(proposalId)
            ? { proposalId, success: false, error: "It changed since." }
            : { proposalId, success: true }
        ),
      };
    },
  }),
}));
vi.mock("../../../_lib/access/use-allow-request", () => ({
  useAllowRequestFromRow: () => ({ busyId: null, allow: async () => "done" }),
}));
vi.mock("./ask-answer", () => ({
  refreshAfterAnswer: () => {},
  AskAnswer: ({
    slot,
    onSettled,
  }: {
    slot: { label: string };
    onSettled: () => void;
  }) => (
    <div data-test-answer={slot.label}>
      <button type="button" onClick={onSettled}>
        Send answer
      </button>
    </div>
  ),
}));
vi.mock("./review-drawer", () => ({
  ReviewDrawer: ({
    open,
    full,
  }: {
    open: { detail: { kind: string; proposalId?: string } } | null;
    full?: boolean;
  }) =>
    open ? (
      <div
        data-test-drawer={open.detail.proposalId ?? open.detail.kind}
        data-full={full ? "yes" : "no"}
      />
    ) : null,
}));
vi.mock("../../../../lib/trpc", () => {
  const reads = (path: string): Read => {
    if (path === "signals.list") return h.signals as Read;
    if (path === "proposals.list") return h.pending as Read;
    if (path === "projects.list")
      return {
        data: {
          items: [
            {
              id: "cccccccc-0000-4000-8000-000000000001",
              name: "Spring catalogue",
            },
          ],
        },
      };
    return {};
  };
  const node = (path: string[]): unknown =>
    new Proxy(() => undefined, {
      get(_target, prop) {
        if (typeof prop !== "string") return undefined;
        if (prop === "useQuery")
          return (input: unknown) => {
            h.asked.push([path.join("."), input]);
            return {
              isLoading: false,
              isError: false,
              isFetching: false,
              error: null,
              refetch: () => undefined,
              data: undefined,
              ...reads(path.join(".")),
            };
          };
        if (prop === "useMutation")
          return () => ({ mutate() {}, mutateAsync: async () => ({}) });
        if (prop === "useUtils") return () => node(["utils"]);
        return node([...path, prop]);
      },
      apply: () => Promise.resolve(),
    });
  return { trpc: node([]) };
});

import { ReviewPage } from "./review-page";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

function serve(
  requests: WaitingRequest[],
  others: ReviewSignal[] = [],
  page: { hasMore?: boolean; unreadable?: string[] } = {}
) {
  h.signals = {
    data: {
      page: {
        blocking: {
          rows: [...others, ...signalsOf(requests)],
          hasMore: false,
          unreadable: [],
          ...page,
        },
      },
    },
  } satisfies Read;
  h.pending = {
    data: { items: requests, pagination: { hasMore: false } },
  } satisfies Read;
}

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  h.search = "";
  h.wide = true;
  h.sent = [];
  h.asked = [];
  h.refused = new Set();
  h.receipts = [];
  h.replaced = [];
  Element.prototype.scrollIntoView = () => {};
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const draw = () => act(() => root.render(<ReviewPage viewer={{}} />));
const $ = (selector: string) => host.querySelector(selector);
const $$ = (selector: string) => [...host.querySelectorAll(selector)];
function button(label: string, within: Element = host): HTMLButtonElement {
  const found = [...within.querySelectorAll("button")].find(
    (b) => b.textContent === label
  );
  expect(found, `a button reading "${label}"`).toBeDefined();
  return found!;
}
const press = async (el: HTMLElement) => {
  await act(async () => {
    el.click();
  });
};
const sentIds = () => (h.sent as Sent[]).flatMap((s) => s.proposalIds);

describe("the page on the real queue", () => {
  beforeEach(() => serve(realRequests(), realQuestions()));

  it("on a wide screen: the first question open, one line per job, the rest behind one line", () => {
    draw();
    expect($$("[data-test-answer]")).toHaveLength(1);
    expect($("[data-test-answer]")!.getAttribute("data-test-answer")).toBe(
      "Question 0?"
    );
    expect($$("[data-job]")).toHaveLength(13);
    const first = $("[data-job]")!;
    expect(first.querySelector("h3")!.textContent).toBe(NOTES_JOB);
    expect(first.querySelector("[data-job-says]")!.textContent).toBe(
      "Adds 14 notes."
    );
    button("Read the 14", first);
    button("Approve 14", first);
    const small = $$("[data-job]").at(-1)!;
    expect(small.textContent).toContain("9 smaller jobs");
    // The sentence names the one deletion; the warning counts it, once each.
    const says = small.querySelector("[data-job-says]")!.textContent!;
    expect(says).toContain("Item 98");
    expect(says).not.toContain("undone");
    expect(small.querySelector("[data-job-forever]")!.textContent).toBe(
      "1 can’t be undone."
    );
    button("Approve all 99");
    expect($("[data-can-wait]")!.textContent).toContain("135 more can wait");
  });

  it("on a phone: every question is a line, answered in place when pressed", async () => {
    h.wide = false;
    draw();
    expect($$("[data-test-answer]")).toHaveLength(0);
    const line = $("[data-answer-first] button") as HTMLButtonElement;
    expect(line.getAttribute("aria-expanded")).toBe("false");
    await press(line);
    expect(line.getAttribute("aria-expanded")).toBe("true");
    expect($$("[data-test-answer]")).toHaveLength(1);
  });

  it("an answered question goes, and the next one opens", async () => {
    draw();
    await press(button("Send answer"));
    expect($("[data-test-answer]")!.getAttribute("data-test-answer")).toBe(
      "Question 1?"
    );
    expect($("[data-answer-first]")!.textContent).not.toContain("Question 0?");
  });

  it("reads a job's requests one by one, each opening in the drawer", async () => {
    draw();
    const first = $("[data-job]")!;
    const says = () => first.querySelector("[data-job-says]")!.className;
    // Cut on the closed line, whole in the opened job.
    expect(says()).toContain("line-clamp");
    await press(button("Read the 14", first));
    expect(says()).not.toContain("line-clamp");
    expect(first.querySelectorAll("[data-job-requests] > *")).toHaveLength(14);
    // All the same change, said by that line: each is only its name.
    const lines = first.querySelector("[data-job-requests]")!.textContent!;
    expect(lines).toContain("Item 13");
    expect(lines).not.toMatch(/Create|Adds/);
    // Their job is the line above them: no row names it again.
    expect(
      first.querySelector("[data-job-requests] [data-row-door=source]")
    ).toBeNull();
  });

  it("approves one job: asks once, sends its 14 bound to what was read, says what was done", async () => {
    draw();
    await press(button("Approve 14", $("[data-job]")!));
    expect($("[data-sweep-confirm]")!.textContent).toContain(
      `Approve 14 from “${NOTES_JOB}”?`
    );
    expect(h.sent).toHaveLength(0);
    await press($("[data-sweep-go]") as HTMLElement);
    expect(h.sent).toHaveLength(1);
    expect(sentIds()).toHaveLength(14);
    expect(Object.values((h.sent[0] as Sent).expectedRevisions)).toEqual(
      Array(14).fill(0)
    );
    expect($("[data-sweep-result]")!.textContent).toContain("14 approved");
    expect($("[data-sweep-result]")!.textContent).toContain("9 questions");
    await press(button("Go on"));
    expect($("[data-sweep-result]")).toBeNull();
    expect($$("[data-job]")).toHaveLength(13);
  });

  it("on a phone, a deletion of several kinds keeps its warning outside the cut sentence", () => {
    h.wide = false;
    serve(
      ["note", "task", "company", "event"].map((kind, n) =>
        request(n, {
          sessionId: sessionId(1),
          sessionGoal: "Clean up",
          proposalType: "delete",
          targetProfileSlug: kind,
          review: { removal: { kind, recoverable: false } },
        })
      )
    );
    draw();
    const job = $("[data-job]")!;
    const says = job.querySelector("[data-job-says]")!;
    expect(says.className).toContain("line-clamp");
    expect(says.textContent).not.toContain("undone");
    const warning = job.querySelector("[data-job-forever]")!;
    expect(says.contains(warning)).toBe(false);
    expect(warning.className).not.toContain("line-clamp");
    expect(warning.textContent).toBe("4 can’t be undone.");
  });

  it("cancel sends nothing and gives the job its line back", async () => {
    draw();
    await press(button("Approve all 99"));
    expect($$("[data-job]")).toHaveLength(0);
    await press(button("Cancel"));
    expect(h.sent).toHaveLength(0);
    expect($$("[data-job]")).toHaveLength(13);
  });
});

describe("Approve all, 300 waiting", () => {
  it("does all of them in calls of 50, names what the pod refused, and what stays with why", async () => {
    const requests = Array.from({ length: 300 }, (_, n) =>
      request(n, {
        sessionId: sessionId(n % 10),
        sessionGoal: `Job ${n % 10}`,
        ...(n === 299 ? { class: "access" } : {}),
      })
    );
    h.refused.add(requestId(7));
    serve(requests, [question(1)]);
    draw();
    await press(button("Approve all 299"));
    const stays = $("[data-sweep-stays]")!.textContent!;
    expect(stays).toContain("2 things stay for you");
    expect(stays).toContain("It gives access, so you decide it alone.");
    expect(stays).toContain("1 question");
    await press($("[data-sweep-go]") as HTMLElement);
    expect(h.sent).toHaveLength(6);
    expect(new Set(sentIds()).size).toBe(299);
    const result = $("[data-sweep-result]")!;
    expect(result.textContent).toContain("298 approved, 1 left out");
    expect(result.querySelector("[data-result-left]")!.textContent).toContain(
      "It changed since."
    );
    await press(button("Read it", result));
    expect($("[data-test-drawer]")!.getAttribute("data-test-drawer")).toBe(
      requestId(7)
    );
  });
});

describe("Approve on a row, and on the ticked ones", () => {
  const into = {
    filing: {
      status: "read",
      into: [{ id: "p1", name: "Spring catalogue" }],
      notThere: false,
    },
  };
  const unread = { filing: { status: "unknown" } };
  const queue = (answers: object[]) => {
    serve(
      answers.map((answer, n) => ({
        ...request(n, { sessionId: sessionId(1), sessionGoal: "Suppliers" }),
        ...answer,
      }))
    );
    draw();
  };
  const openJob = (n: number) => press(button(`Read the ${n}`));
  const approveRow = (n: number) =>
    press(
      $$("[data-job-requests] button").filter(
        (b) => b.textContent === "Approve"
      )[n] as HTMLElement
    );
  const tickAll = async () => {
    for (const box of $$('[data-job-requests] input[type="checkbox"]'))
      await press(box as HTMLElement);
  };

  it("a row that files in no project is approved at once", async () => {
    queue([{}, {}]);
    await openJob(2);
    await approveRow(0);
    expect($("[data-sweep-confirm]")).toBeNull();
    expect(sentIds()).toHaveLength(1);
  });

  it("a row that files in a project asks first, with the line, and sends once confirmed", async () => {
    queue([into, into]);
    await openJob(2);
    await approveRow(0);
    expect(h.sent).toHaveLength(0);
    expect($("[data-filing-count]")!.textContent).toBe(
      "1 will be filed in a project: its members will be able to read it."
    );
    await press($("[data-sweep-go]") as HTMLElement);
    expect(sentIds()).toHaveLength(1);
  });

  it("a row whose answer could not be read asks first too", async () => {
    queue([unread, unread]);
    await openJob(2);
    await approveRow(0);
    expect(h.sent).toHaveLength(0);
    expect($("[data-sweep-confirm]")!.textContent).toContain(
      "Couldn’t check whether 1 of them"
    );
  });

  it("the ticked ones: at once when none is filed, else the count first", async () => {
    queue([{}, {}]);
    await openJob(2);
    await tickAll();
    await press(button("Approve 2", $('[role="toolbar"]')!));
    expect($("[data-sweep-confirm]")).toBeNull();
    expect(sentIds()).toHaveLength(2);
  });

  it("the ticked ones, one of them filed: the count first", async () => {
    queue([into, {}]);
    await openJob(2);
    await tickAll();
    await press(button("Approve 2", $('[role="toolbar"]')!));
    expect(h.sent).toHaveLength(0);
    expect($("[data-filing-count]")!.textContent).toContain("1 will be filed");
  });
});

describe("the page's states", () => {
  it("asks the pod for every waiting request, and none of a draft session", () => {
    serve([]);
    draw();
    const [, input] = h.asked.find(([path]) => path === "proposals.list")!;
    expect(input).toMatchObject({
      status: "pending",
      limit: 1000,
      excludeDraftSessions: true,
    });
  });

  it("a request the list cut says to open it, and is not approved from its row", async () => {
    const rows = [1, 2, 3].map((n) =>
      request(n, { sessionId: sessionId(1), sessionGoal: "Suppliers" })
    );
    serve([
      { ...rows[0]!, listOmitted: { texts: ["content"] } },
      rows[1]!,
      rows[2]!,
    ]);
    draw();
    await press(button("Read the 3"));
    const [cut, whole] = $$("[data-job-requests] > *");
    expect(cut!.textContent).toContain("Long: open it to read all of it");
    expect(whole!.textContent).not.toContain("Long: open it");
    const approves = (row: Element) =>
      [...row.querySelectorAll("button")].some(
        (b) => b.textContent === "Approve"
      );
    expect(approves(cut!)).toBe(false);
    expect(approves(whole!)).toBe(true);
  });

  it("nothing waits: all clear, and no approve", () => {
    serve([]);
    draw();
    expect($("[data-all-clear]")!.textContent).toContain(
      "Nothing waits for you"
    );
    expect($("[data-approve-all]")).toBeNull();
  });

  it("nothing now, but some can wait: said, with its number", () => {
    serve([], realQuestions().slice(9));
    draw();
    expect($("[data-all-clear]")).not.toBeNull();
    expect($("[data-can-wait]")!.textContent).toContain("135 more can wait");
  });

  it("a failed read is never all clear, and offers a retry", () => {
    h.signals = { isError: true } satisfies Read;
    h.pending = { isError: true } satisfies Read;
    draw();
    expect($("[data-all-clear]")).toBeNull();
    expect(host.textContent).toContain(
      "Couldn’t load what is waiting for you."
    );
    button("Try again");
  });

  it("while it reads: a skeleton, never all clear", () => {
    h.signals = { isLoading: true } satisfies Read;
    h.pending = { isLoading: true } satisfies Read;
    draw();
    expect($("[aria-busy]")).not.toBeNull();
    expect($("[data-all-clear]")).toBeNull();
  });

  it("the requests failed, the questions loaded: said once, in their place, with no number", () => {
    serve([], realQuestions());
    h.pending = { isError: true } satisfies Read;
    draw();
    expect(host.textContent).not.toContain("Some requests couldn’t be loaded");
    expect(host.textContent).toContain("The requests couldn’t be read.");
    expect($("[data-column=ready] h2")!.textContent).toBe("Ready for your yes");
    // Everything that was read is still shown.
    expect($("[data-column=you] h2")!.textContent).toBe("Answer first 9");
    expect($("[data-can-wait]")!.textContent).toContain("135 more can wait");
    expect($("[data-approve-all]")).toBeNull();
  });

  it("the signals failed, the requests loaded: every request is still listed", () => {
    const requests = [1, 2, 3].map((n) =>
      request(n, { sessionId: sessionId(1), sessionGoal: "Suppliers" })
    );
    serve(requests);
    h.signals = { isError: true } satisfies Read;
    draw();
    expect(host.textContent).toContain("Some requests couldn’t be loaded");
    button("Approve 3");
  });

  it("the requests still load: their column waits, it does not say there are none", () => {
    serve([], [question(1)]);
    h.pending = { isLoading: true } satisfies Read;
    draw();
    expect($("[data-column=ready] [aria-busy]")).not.toBeNull();
    expect(host.textContent).not.toContain("Nothing to approve");
  });

  it("access is listed to decide one at a time, never in a job", () => {
    serve([
      request(1, { class: "access" }),
      ...[2, 3, 4].map((n) =>
        request(n, { sessionId: sessionId(1), sessionGoal: "Suppliers" })
      ),
    ]);
    draw();
    expect($("[aria-label='Decide one at a time']")!.textContent).toContain(
      "Item 1"
    );
    button("Approve 3");
  });
});

describe("a long request in the confirm", () => {
  it("is named with a door, for one job and for all, and the confirm stays", async () => {
    const rows = [1, 2, 3, 4, 5, 6].map((n) =>
      request(n, {
        sessionId: sessionId(n < 4 ? 1 : 2),
        sessionGoal: n < 4 ? "Suppliers" : "Tidy up",
      })
    );
    serve([
      { ...rows[0]!, listOmitted: { texts: ["content"] } },
      ...rows.slice(1),
    ]);
    draw();
    for (const label of ["Approve 3", "Approve all 6"]) {
      await press(button(label));
      const long = $("[data-sweep-long]")!;
      expect(long.querySelectorAll("li")).toHaveLength(1);
      expect(long.textContent).toContain("Item 1");
      await press(long.querySelector("button")!);
      expect($("[data-test-drawer]")!.getAttribute("data-test-drawer")).toBe(
        requestId(1)
      );
      expect($("[data-sweep-confirm]")).not.toBeNull();
      await press(button("Cancel"));
    }
    // Still taken: the name is information, never a hold.
    await press(button("Approve all 6"));
    await press($("[data-sweep-go]") as HTMLElement);
    expect(sentIds()).toHaveLength(6);
  });
});

describe("the page takes the shape of what waits", () => {
  const job = (from: number, session: number, goal: string) =>
    [0, 1, 2].map((i) =>
      request(from + i, { sessionId: sessionId(session), sessionGoal: goal })
    );
  const layout = () => $("[data-layout]")!.getAttribute("data-layout");

  for (const wide of [true, false])
    it(`one job and no question, ${wide ? "wide" : "phone"}: one column, one primary, nothing to group`, () => {
      h.wide = wide;
      serve(job(1, 1, "Pod care"));
      draw();
      expect(layout()).toBe("one");
      expect($("[data-column=you]")!.childElementCount).toBe(0);
      // The same press is offered once, as the page's one filled button.
      expect($("[data-approve-all]")).toBeNull();
      expect($$("[data-approve-job]")).toHaveLength(1);
      expect($("[data-approve-job]")!.getAttribute("data-approve-job")).toBe(
        "lead"
      );
      expect($("[aria-label^='Group by']")).toBeNull();
    });

  it("questions and no job: one column, and no empty list of requests", () => {
    serve([], [question(1), question(2)]);
    draw();
    expect(layout()).toBe("one");
    expect($("[data-column=ready]")).toBeNull();
    expect($$("[data-answer-first] > li")).toHaveLength(2);
  });

  it("both: side by side, questions first", () => {
    serve([...job(1, 1, "A"), ...job(4, 2, "B")], [question(1)]);
    draw();
    expect(layout()).toBe("beside");
    expect(
      $$("[data-column]").map((c) => c.getAttribute("data-column"))
    ).toEqual(["you", "ready"]);
    button("Approve all 6");
    expect(
      $$("[data-approve-job]").map((b) => b.getAttribute("data-approve-job"))
    ).toEqual(["", ""]);
  });

  it("no question but something to decide alone: what is ready comes first", () => {
    serve([...job(1, 1, "A"), request(9, { class: "access" })]);
    draw();
    expect(layout()).toBe("one");
    expect(
      $$("[data-column]").map((c) => c.getAttribute("data-column"))
    ).toEqual(["ready", "you"]);
  });

  it("on a phone the page's button has its own row, off the title's", () => {
    h.wide = false;
    serve([...job(1, 1, "A"), ...job(4, 2, "B")]);
    draw();
    expect($("header")!.textContent).toBe("RequestsHistory");
    expect($("[data-approve-row] [data-approve-all]")).not.toBeNull();
    expect($$("[data-approve-all]")).toHaveLength(1);
  });

  it("on a phone, what can wait comes after what is ready", () => {
    h.wide = false;
    serve([...job(1, 1, "A"), ...job(4, 2, "B")], realQuestions());
    draw();
    const ready = $("[data-column=ready]")!;
    const later = $("[data-can-wait]")!;
    expect($$("[data-can-wait]")).toHaveLength(1);
    expect(
      ready.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it("one job over two kinds of change can still be grouped", () => {
    serve([
      ...job(1, 1, "A"),
      request(8, {
        sessionId: sessionId(1),
        sessionGoal: "A",
        proposalType: "update",
      }),
    ]);
    draw();
    expect($("[aria-label^='Group by']")).not.toBeNull();
    expect($("[data-approve-all]")).toBeNull();
  });

  it("every button's spoken name holds the words it shows", async () => {
    serve([...job(1, 1, "A"), ...job(4, 2, "B")]);
    draw();
    await press(button("Read the 3"));
    const off = $$("[data-job-list] button[aria-label]").filter(
      (b) =>
        b.textContent &&
        !b
          .getAttribute("aria-label")!
          .toLowerCase()
          .includes(b.textContent.toLowerCase())
    );
    expect(off.map((b) => b.getAttribute("aria-label"))).toEqual([]);
  });
});

describe("addresses links still name", () => {
  beforeEach(() => serve(realRequests(), realQuestions()));
  const names = () => $$("[data-job] h3").map((e) => e.textContent);

  it("?group= in its old words", () => {
    h.search = "group=package";
    draw();
    expect(names()).toEqual([
      "Changes to notes",
      "New notes",
      "Notes to remove",
    ]);
  });

  it("?group=project, and ?project= narrows to one", () => {
    h.search = "group=project";
    draw();
    expect(names()).toEqual(["Spring catalogue", "No project"]);
    act(() => root.unmount());
    root = createRoot(host);
    h.search = `project=${PROJECT}`;
    draw();
    expect(names()).toEqual(["Spring catalogue"]);
    button("Approve 13");
    expect(host.textContent).toContain("Only Spring catalogue");
  });

  it("?type=asks narrows to the questions", () => {
    h.search = "type=asks";
    draw();
    expect($$("[data-job]")).toHaveLength(0);
    expect($("[data-answer-first]")).not.toBeNull();
  });

  it("?focus= on a request opens it in the drawer; on a phone it fills the screen", () => {
    h.search = `focus=${requestId(3)}`;
    h.wide = false;
    draw();
    const drawer = $("[data-test-drawer]")!;
    expect(drawer.getAttribute("data-test-drawer")).toBe(requestId(3));
    expect(drawer.getAttribute("data-full")).toBe("yes");
  });

  it("?focus= on a question opens it where it stands", () => {
    h.search = `focus=${encodeURIComponent(question(4).id)}`;
    draw();
    expect($("[data-test-drawer]")).toBeNull();
    expect($("[data-test-answer]")!.getAttribute("data-test-answer")).toBe(
      "Question 4?"
    );
  });

  it("?focus= on a request that was decided still opens its page", () => {
    h.search = `focus=${requestId(999)}`;
    draw();
    expect($("[data-test-drawer]")!.getAttribute("data-test-drawer")).toBe(
      requestId(999)
    );
  });
});
