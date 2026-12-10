/**
 * The rules of the pod's one input (Home's pill and the ⌘K bar): which rows
 * it offers under what was typed and in which order, what Enter may take,
 * how a process's inputs are asked, and what each route's answer says.
 *
 * Not covered: the reads and the mutations themselves (`intent-routes.tsx`
 * asks the pod; no browser here), and the look (dogfood).
 */
import { describe, expect, it } from "vitest";
import { catalogProblems } from "@synap-core/types/i18n";

import { en, fr } from "./copy";
import {
  alreadyFiled,
  canTake,
  failedOutcome,
  intentRows,
  keepOutcome,
  leadingProcess,
  moveHighlight,
  NOTE_TITLE_MAX,
  noteTitle,
  processAct,
  requiredInputs,
  runOutcome,
  SESSION_FROM_WORDS_HOLDS_FILE,
  STRONG_MATCH_TERMS,
  type ProcessMatchLike,
} from "./routes-model";

function process(over: Partial<ProcessMatchLike> = {}): ProcessMatchLike {
  return {
    id: "p1",
    name: "Build a prospect list",
    reason: "You mentioned “prospect”, “list”",
    scope: "session",
    runsWithoutSubject: true,
    workspaceId: null,
    params: [],
    signals: [{ type: "intent", terms: ["prospect", "list"] }],
    ...over,
  };
}

type RowsInput = Parameters<typeof intentRows<string, ProcessMatchLike>>[0];
const rows = (over: Partial<RowsInput> = {}) =>
  intentRows<string, ProcessMatchLike>({
    typed: "prepare the prospect list",
    find: [],
    findKey: (r) => `find-${r}`,
    process: null,
    attached: false,
    ...over,
  });

describe("the catalog", () => {
  it("French holds every English key, with the same params", () => {
    expect(catalogProblems({ en, fr })).toEqual([]);
  });
});

describe("the rows under what was typed", () => {
  it("a strong process leads, then what the pod found, then Start work, then Keep as a note", () => {
    const list = rows({ find: ["a", "b"], process: process() });
    expect(list.map((r) => r.kind)).toEqual([
      "process",
      "find",
      "find",
      "session",
      "note",
    ]);
    expect(list.map((r) => r.key)).toEqual([
      "process-p1",
      "find-a",
      "find-b",
      "route-session",
      "route-note",
    ]);
  });

  it("with no process, the first find row is the first row (Enter opens it)", () => {
    expect(rows({ find: ["a"] }).map((r) => r.kind)).toEqual([
      "find",
      "session",
      "note",
    ]);
  });

  it("nothing found still offers the two routes", () => {
    expect(rows().map((r) => r.kind)).toEqual(["session", "note"]);
  });

  it("the pill caps the find rows and never the routes; the bar draws every find row", () => {
    const find = ["a", "b", "c", "d", "e", "f", "g", "h"];
    const pill = rows({ find, cap: 6 });
    expect(pill.filter((r) => r.kind === "find")).toHaveLength(6);
    expect(pill.slice(-2).map((r) => r.kind)).toEqual(["session", "note"]);
    expect(rows({ find }).filter((r) => r.kind === "find")).toHaveLength(8);
  });

  it("one letter starts nothing: only what the pod found", () => {
    expect(
      rows({ typed: "a", find: ["x"], process: process() }).map((r) => r.kind)
    ).toEqual(["find"]);
    expect(rows({ typed: "" })).toEqual([]);
  });

  it("an attachment rides on Start work only when the session will hold it: a route known to lose the file is not offered", () => {
    const input = {
      typed: "prepare the prospect list",
      find: ["a"],
      findKey: (r: string) => r,
      process: process(),
      attached: true,
    };
    expect(
      intentRows({ ...input, sessionHoldsFile: true }).map((r) => r.kind)
    ).toEqual(["session", "note"]);
    expect(
      intentRows({ ...input, sessionHoldsFile: false }).map((r) => r.kind)
    ).toEqual(["note"]);
    // The input's own answer today: a session started from words has no
    // space, so Keep as a note is the first row.
    expect(SESSION_FROM_WORDS_HOLDS_FILE).toBe(false);
    expect(intentRows(input).map((r) => r.kind)).toEqual(["note"]);
    // Without a file the session row is offered as before.
    expect(
      intentRows({ ...input, attached: false }).map((r) => r.kind)
    ).toContain("session");
  });

  it("an attachment with no words can only be kept", () => {
    expect(rows({ typed: "", attached: true }).map((r) => r.kind)).toEqual([
      "note",
    ]);
  });
});

describe("which process leads", () => {
  it("the door's best row, when the person's words name it strongly", () => {
    const best = process();
    expect(leadingProcess([best, process({ id: "p2" })])).toBe(best);
    expect(STRONG_MATCH_TERMS).toBe(2);
  });

  it("one shared word is not a lead, nor is a match on a kind or a role", () => {
    expect(
      leadingProcess([
        process({ signals: [{ type: "intent", terms: ["list"] }] }),
      ])
    ).toBeNull();
    expect(
      leadingProcess([
        process({
          signals: [
            { type: "intent", terms: ["list"] },
            { type: "profile", terms: ["prospect", "list"] },
          ],
        }),
      ])
    ).toBeNull();
  });

  it("the same word counted twice is one word", () => {
    expect(
      leadingProcess([
        process({
          signals: [
            { type: "intent", terms: ["list"] },
            { type: "intent", terms: ["list"] },
          ],
        }),
      ])
    ).toBeNull();
  });

  it("no answer, or an empty one, leads nothing", () => {
    expect(leadingProcess(undefined)).toBeNull();
    expect(leadingProcess([])).toBeNull();
  });
});

describe("how a process row acts", () => {
  it("runs when nothing is owed: no param, an optional one, or one with a default", () => {
    expect(processAct(process())).toEqual({ act: "run" });
    expect(
      processAct(
        process({
          params: [
            { name: "tone", type: "text" },
            { name: "count", type: "number", required: true, default: 20 },
          ],
        })
      )
    ).toEqual({ act: "run" });
  });

  it("asks for each required input that has no default, in the declared order", () => {
    expect(
      processAct(
        process({
          params: [
            { name: "audience", label: "Audience to prospect", required: true },
            { name: "batch_size", type: "number", required: true },
            {
              name: "channel",
              type: "choice",
              required: true,
              options: ["email", "linkedin"],
            },
            { name: "dry_run", type: "boolean", required: true },
            { name: "note", type: "text" },
          ],
        })
      )
    ).toEqual({
      act: "ask",
      inputs: [
        {
          name: "audience",
          label: "Audience to prospect",
          field: "text",
          options: [],
        },
        {
          name: "batch_size",
          label: "Batch size",
          field: "number",
          options: [],
        },
        {
          name: "channel",
          label: "Channel",
          field: "enum",
          options: ["email", "linkedin"],
        },
        { name: "dry_run", label: "Dry run", field: "boolean", options: [] },
      ],
    });
  });

  it("a choice that declares no option is asked as text, as the run takes it", () => {
    expect(
      processAct(
        process({
          params: [{ name: "segment", type: "choice", required: true }],
        })
      )
    ).toEqual({
      act: "ask",
      inputs: [
        { name: "segment", label: "Segment", field: "text", options: [] },
      ],
    });
  });

  it("goes to the process's page when it cannot start from words: a record to pick, a secret, a subject, a project's method", () => {
    const page = { act: "page" };
    expect(
      processAct(
        process({ params: [{ name: "deal", type: "entity", required: true }] })
      )
    ).toEqual(page);
    expect(
      processAct(
        process({
          params: [
            { name: "audience", required: true },
            { name: "api_key", required: true },
          ],
        })
      )
    ).toEqual(page);
    expect(processAct(process({ runsWithoutSubject: false }))).toEqual(page);
    expect(processAct(process({ scope: "project" }))).toEqual(page);
  });

  it("a default that holds no value is no default, as the run door reads it", () => {
    for (const none of [null, "", "   "]) {
      expect(
        processAct(
          process({
            params: [{ name: "audience", required: true, default: none }],
          })
        )
      ).toMatchObject({ act: "ask" });
    }
    expect(
      processAct(
        process({
          params: [{ name: "dry_run", required: true, default: false }],
        })
      )
    ).toEqual({ act: "run" });
  });

  it("reads a declaration that is not a list as no input", () => {
    expect(requiredInputs(null)).toEqual([]);
    expect(requiredInputs({ name: "x", required: true })).toEqual([]);
    expect(requiredInputs([null, "x", { required: true }])).toEqual([]);
  });
});

describe("what Enter may take", () => {
  it("a find row at any time: it only opens a page", () => {
    expect(canTake({ kind: "find" }, true)).toBe(true);
  });

  it("a route only once the list has settled for the words typed: it writes", () => {
    for (const kind of ["process", "session", "note"]) {
      expect(canTake({ kind }, true)).toBe(false);
      expect(canTake({ kind }, false)).toBe(true);
    }
  });

  it("a row whose request waits for approval is not sent again; the other rows still are", () => {
    const filed = new Set(["process-p1"]);
    expect(alreadyFiled({ key: "process-p1" }, filed)).toBe(true);
    expect(alreadyFiled({ key: "route-note" }, filed)).toBe(false);
    expect(alreadyFiled({ key: "process-p1" }, new Set())).toBe(false);
  });

  it("nothing when there is no row", () => {
    expect(canTake(undefined, false)).toBe(false);
  });

  it("the highlight stays inside the rows drawn", () => {
    expect(moveHighlight(0, "ArrowDown", 3)).toBe(1);
    expect(moveHighlight(2, "ArrowDown", 3)).toBe(2);
    expect(moveHighlight(0, "ArrowUp", 3)).toBe(0);
    expect(moveHighlight(1, "ArrowUp", 3)).toBe(0);
    expect(moveHighlight(4, "ArrowDown", 0)).toBe(0);
  });
});

describe("what a process run answers", () => {
  const answer = (over: Record<string, unknown>) => ({
    status: "running",
    message: "",
    proposalId: null,
    session: null,
    ...over,
  });

  it("a run that started lands on its session", () => {
    expect(runOutcome("X", answer({ session: { id: "s1" } }))).toEqual({
      kind: "go",
      to: { object: "session", id: "s1" },
    });
  });

  it("a run that waits for approval is said as waiting, with a door to the request, and is not a failure", () => {
    expect(
      runOutcome(
        "Build a list",
        answer({ status: "proposed", proposalId: "pr1" })
      )
    ).toEqual({
      kind: "said",
      tone: "wait",
      message: { key: "route.run.proposed", vars: { name: "Build a list" } },
      door: {
        key: "route.door.request",
        to: { object: "proposal", id: "pr1" },
      },
    });
  });

  it("a proposed run with no request id still says it waits, with no door", () => {
    const out = runOutcome("X", answer({ status: "proposed" }));
    expect(out).toMatchObject({ kind: "said", tone: "wait" });
    expect(out).not.toHaveProperty("door");
  });

  it("a run already going names its session in the pod's words", () => {
    expect(
      runOutcome(
        "X",
        answer({
          status: "already_running",
          message: "Already running.",
          session: { id: "s2" },
        })
      )
    ).toEqual({
      kind: "said",
      tone: "ok",
      message: { text: "Already running." },
      door: { key: "route.door.session", to: { object: "session", id: "s2" } },
    });
  });

  it("a run that did not start says why and is never read as started", () => {
    for (const status of ["blocked", "skipped"]) {
      expect(
        runOutcome("X", answer({ status, message: "Not enabled here." }))
      ).toEqual({
        kind: "said",
        tone: "fail",
        message: { text: "Not enabled here." },
      });
    }
    // "running" with no session to land on is not a start either.
    expect(runOutcome("X", answer({ message: "?" }))).toMatchObject({
      kind: "said",
      tone: "fail",
    });
  });
});

describe("what keeping a note answers", () => {
  it("a note kept names its door", () => {
    expect(
      keepOutcome({ status: "applied", created: [{ entityId: "e1" }] })
    ).toEqual({
      kind: "said",
      tone: "ok",
      message: { key: "route.keep.done" },
      door: { key: "route.door.note", to: { object: "entity", id: "e1" } },
    });
  });

  it("a text that matched a note already kept says so, and opens that one", () => {
    expect(
      keepOutcome({
        status: "applied",
        created: [{ entityId: "e1", linked: true }],
      })
    ).toMatchObject({
      tone: "ok",
      message: { key: "route.keep.already" },
      door: { to: { object: "entity", id: "e1" } },
    });
  });

  it("a note that waits for approval opens its request", () => {
    expect(
      keepOutcome({
        status: "proposed",
        created: [],
        proposalIds: ["pr1", "pr2"],
      })
    ).toEqual({
      kind: "said",
      tone: "wait",
      message: { key: "route.keep.proposed" },
      door: {
        key: "route.door.request",
        to: { object: "proposal", id: "pr1" },
      },
    });
    expect(
      keepOutcome({ status: "proposed", created: [], proposalId: "pr9" })
    ).toMatchObject({ door: { to: { id: "pr9" } } });
  });

  it("applied with nothing created is not a note kept", () => {
    expect(keepOutcome({ status: "applied", created: [] })).toEqual({
      kind: "said",
      tone: "fail",
      message: { key: "route.keep.none" },
    });
  });
});

describe("a route that failed", () => {
  it("is said in our words, with the pod's own as the detail", () => {
    expect(
      failedOutcome(new Error("No space."), "route.session.failed")
    ).toEqual({
      kind: "said",
      tone: "fail",
      message: { key: "route.session.failed" },
      detail: "No space.",
    });
    expect(failedOutcome(undefined, "route.keep.failed")).toEqual({
      kind: "said",
      tone: "fail",
      message: { key: "route.keep.failed" },
    });
  });

  it("every key an outcome names is a key of the catalog", () => {
    const keys = [
      runOutcome("X", {
        status: "proposed",
        message: "",
        proposalId: "p",
        session: null,
      }),
      runOutcome("X", {
        status: "already_running",
        message: "m",
        proposalId: null,
        session: { id: "s" },
      }),
      keepOutcome({ status: "applied", created: [{ entityId: "e" }] }),
      keepOutcome({
        status: "applied",
        created: [{ entityId: "e", linked: true }],
      }),
      keepOutcome({ status: "applied", created: [] }),
      keepOutcome({ status: "proposed", created: [], proposalId: "p" }),
    ].flatMap((o) =>
      o.kind === "said"
        ? [
            ...("key" in o.message ? [o.message.key] : []),
            ...(o.door ? [o.door.key] : []),
          ]
        : []
    );
    expect(keys.length).toBeGreaterThanOrEqual(8);
    for (const key of keys) expect(en).toHaveProperty([key]);
  });
});

describe("a note's title", () => {
  it("is its first line", () => {
    expect(noteTitle("  Call Ada \nabout the list", "x")).toBe("Call Ada");
  });

  it("a long line is cut on a word, and says it was cut", () => {
    const long = "word ".repeat(40).trim();
    const title = noteTitle(long, "x");
    expect(title.endsWith("…")).toBe(true);
    expect(title.length).toBeLessThanOrEqual(NOTE_TITLE_MAX + 1);
    expect(title).not.toMatch(/ …$/);
    expect(long.startsWith(title.slice(0, -1))).toBe(true);
  });

  it("no words falls back", () => {
    expect(noteTitle("  \n", "Attachment")).toBe("Attachment");
  });
});
