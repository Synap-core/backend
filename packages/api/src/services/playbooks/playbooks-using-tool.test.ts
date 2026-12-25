/**
 * The playbooks named for a tool: by what they declare, in the state the
 * record is in. Stubbed: the list read, the record read, the two row reads.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  work: [] as unknown[] | null,
  faces: [] as unknown[],
  intents: [] as unknown[],
  session: [] as unknown[],
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  return {
    ...actual,
    db: {
      select: () => ({
        from: (table: unknown) => ({
          where: async () =>
            table === actual.focusSessions ? h.session : h.intents,
        }),
      }),
    },
  };
});
vi.mock("./startable.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./startable.js")>()),
  readStartables: async () => {
    if (h.work === null) throw new Error("down");
    return { goals: [], work: h.work };
  },
}));
vi.mock("./record-state.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./record-state.js")>()),
  readRecordFaces: async () => h.faces,
}));

import { playbooksUsingTool, toolsNamed } from "./playbooks-using-tool.js";

const playbook = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  name: id,
  description: `${id}, explained.`,
  subjectProfile: null,
  tools: [],
  stages: [],
  ...over,
});
const LIST = playbook("Build a list", { tools: ["search_external"] });
const BILL = playbook("Bill", {
  subjectProfile: { profileSlug: "invoice" },
  tools: ["fetch_record", "send_message"],
  stages: [{ key: "a", name: "A", subjectStatus: "draft" }],
});
const invoice = (status: string) => ({
  id: "i1",
  slug: "invoice",
  properties: {},
  status,
  category: null,
  options: [
    { key: "draft", category: "started" },
    { key: "paid", category: "done" },
  ],
});
const names = async (p: Partial<Parameters<typeof playbooksUsingTool>[0]>) => {
  const said = await playbooksUsingTool({ userId: "u", tools: [], ...p });
  return said && "playbooks" in said ? said.playbooks.map((x) => x.name) : said;
};

beforeEach(() => {
  h.work = [LIST, BILL];
  h.faces = [];
  h.intents = [];
  h.session = [];
});

describe("playbooksUsingTool", () => {
  it("an intent names the playbook that declares it, with its start call", async () => {
    const said = await playbooksUsingTool({
      userId: "u",
      tools: ["search_external"],
    });
    expect(said).toMatchObject({
      playbooks: [
        {
          name: "Build a list",
          start: {
            tool: "synap_start_session",
            args: { templateId: "Build a list" },
          },
        },
      ],
    });
  });

  it("a verb names the playbook that declares its intent", async () => {
    expect(await names({ tools: ["messaging.send"] })).toBeUndefined();
    h.intents = [{ intent: "send_message" }];
    expect(await names({ tools: ["messaging.send"] })).toEqual(["Bill"]);
  });

  it("a tool only one stage declares counts too", async () => {
    h.work = [playbook("Staged", { stages: [{ tools: ["send_message"] }] })];
    expect(await names({ tools: ["send_message"] })).toEqual(["Staged"]);
  });

  it("reading or writing the pod's own records names nothing", async () => {
    expect(await names({ tools: ["fetch_record"] })).toBeUndefined();
  });

  it("the record a call is about: started on it while it fits, left out when past", async () => {
    const call = { userId: "u", tools: ["send_message"], entityId: "i1" };
    h.faces = [invoice("draft")];
    expect(await playbooksUsingTool(call)).toMatchObject({
      playbooks: [{ start: { args: { subjectEntityId: "i1" } } }],
    });
    h.faces = [invoice("paid")];
    expect(await playbooksUsingTool(call)).toBeUndefined();
  });

  it("a playbook that only runs by itself is not named", async () => {
    h.work = [
      playbook("Nightly", {
        tools: ["send_message"],
        subjectProfile: {
          profileSlug: "invoice",
          activators: [{ on: "created", mode: "run" }],
        },
      }),
    ];
    expect(await names({ tools: ["send_message"] })).toBeUndefined();
  });

  it("a run that follows a playbook is told nothing; one that follows none is", async () => {
    const call = { tools: ["send_message"], sessionId: "s1" };
    h.session = [{ playbookId: "p1" }];
    expect(await names(call)).toBeUndefined();
    h.session = [{ playbookId: null }];
    expect(await names(call)).toEqual(["Bill"]);
  });

  it("a failed read is said, never 'none'", async () => {
    h.work = null;
    expect(await names({ tools: ["send_message"] })).toMatchObject({
      status: "unavailable",
    });
  });
});

describe("which tools a search was about", () => {
  // The words agents used in the trial runs, and what the search found for them.
  const FOUND = [
    { verbs: [{ id: "messaging.accounts" }] },
    { verbs: [{ id: "ai.triage", intent: "enrich_entity" }] },
    { verbs: [{ id: "messaging.send", intent: "send_message" }] },
    { verbs: [{ id: "market.search" }] },
  ];
  it.each([
    "send an email",
    "send email message to a lead messaging.send",
    "messaging.send email message to a person",
    "send email follow-up",
  ])("%s: the tool that sends, never one found by its description", (words) => {
    const tools = toolsNamed(words, FOUND);
    expect(tools).toContain("messaging.send");
    expect(tools).toContain("send_message");
    expect(tools).not.toContain("enrich_entity");
    expect(tools).not.toContain("market.search");
  });

  it("the verbs the query names, not every verb of the same pack", () => {
    const rows = [
      {
        verbs: [
          { id: "gmail_send", intent: "send_message" },
          { id: "gmail_search", intent: "search_external" },
        ],
      },
    ];
    expect(toolsNamed("web read search", rows)).toEqual([
      "gmail_search",
      "search_external",
    ]);
  });
});
