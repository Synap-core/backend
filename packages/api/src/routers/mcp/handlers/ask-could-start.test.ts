/**
 * `couldStart` on an ask reply: said when the words name a template, when the
 * question names a record a playbook is made for, or when nothing was found;
 * silent on a plain question. Stubbed: the list read and the matcher's rows.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  startables: null as unknown,
  recordRows: [] as Array<{ id: string }>,
  asked: [] as unknown[],
  unfit: new Set<string>(),
}));

vi.mock("../../../services/playbooks/startable.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../services/playbooks/startable.js")
  >()),
  readStartables: async () => {
    if (h.startables instanceof Error) throw h.startables;
    return h.startables;
  },
}));
vi.mock("./shared.js", () => ({
  resolveEntityWorkspaceId: async () => ({ workspaceId: "ws-1" }),
}));
vi.mock("../../playbooks.js", () => ({
  matchPlaybooks: async (_ctx: unknown, input: unknown) => {
    h.asked.push(input);
    return h.recordRows;
  },
}));

vi.mock("../../../services/playbooks/record-state.js", () => ({
  unfitForRecord: async () => h.unfit,
}));

import { askCouldStart } from "./ask-could-start.js";

const template = (id: string, name: string, scope: string | null) => ({
  id,
  name,
  scope,
  description: `${name}, explained.`,
  goalTemplate: null,
  stages: [],
  metadata: {},
});
const goal = template("g1", "Sign the first clients", "project");
const lead = template("w1", "Qualify a lead", null);
const ask = (query: string, sources: unknown[] = []) =>
  askCouldStart({ query, userId: "u", sources: sources as never });
/** The hint, or none. A list that was not read fails the test. */
const hint = async (query: string, sources: unknown[] = []) => {
  const said = await ask(query, sources);
  if (said && "status" in said) throw new Error("the list was not read");
  return said;
};

beforeEach(() => {
  h.startables = { goals: [goal], work: [lead] };
  h.recordRows = [];
  h.asked = [];
  h.unfit = new Set();
});

describe("askCouldStart", () => {
  it("words that name a goal template: it, with the call that starts it", async () => {
    const said = await hint("sign my first clients", [
      { substrate: "semantic", id: "e1", title: "Rivemont" },
    ]);
    expect(said?.fits).toEqual([
      {
        id: "g1",
        name: "Sign the first clients",
        for: "Sign the first clients, explained",
        start: "synap_start_track playbookId",
      },
    ]);
    expect(said).not.toHaveProperty("subjectEntityId");
  });

  it("a record named in the question: the playbook made for its role", async () => {
    h.recordRows = [{ id: "w1" }, { id: "hidden" }];
    const said = await hint("Brumelle société", [
      { substrate: "semantic", id: "e1", title: "Brumelle" },
    ]);
    expect(said?.fits?.map((f) => [f.name, f.start])).toEqual([
      ["Qualify a lead", "synap_start_session templateId"],
    ]);
    expect(said?.subjectEntityId).toBe("e1");
    expect(h.asked).toEqual([{ workspaceId: "ws-1", entityId: "e1" }]);
  });

  it("the playbook that moves the record's status leads, whatever its name", async () => {
    const enrich = template("w0", "Enrich a lead", null);
    const qualify = {
      ...lead,
      stages: [{ key: "a", name: "Research", subjectStatus: "researching" }],
    };
    h.startables = { goals: [goal], work: [enrich, qualify] };
    h.recordRows = [{ id: "w0" }, { id: "w1" }];
    const said = await hint("Brumelle société", [
      { substrate: "semantic", id: "e1", title: "Brumelle" },
    ]);
    expect(said?.fits?.map((f) => f.id)).toEqual(["w1", "w0"]);
  });

  it("words that name a playbook the found record is past: not offered", async () => {
    const paid = [{ substrate: "semantic", id: "e1", title: "Brumelle" }];
    expect((await hint("qualify the lead Brumelle", paid))?.fits).toHaveLength(
      1
    );
    h.unfit = new Set(["w1"]);
    expect(await ask("qualify the lead Brumelle", paid)).toBeUndefined();
  });

  it("nothing found: the goal templates by name", async () => {
    const said = await hint("promener des chiens");
    expect(said).toMatchObject({ goals: ["Sign the first clients"] });
    expect(said).not.toHaveProperty("fits");
  });

  it("a plain question with an answer is left alone", async () => {
    expect(
      await ask("who runs purchasing", [
        { substrate: "semantic", id: "e2", title: "Paul Revel" },
      ])
    ).toBeUndefined();
    expect(h.asked).toEqual([]);
  });

  it("no playbook access: no hint. A failed read is said, never 'none fits'", async () => {
    h.startables = null;
    expect(await ask("sign my first clients")).toBeUndefined();
    h.startables = new Error("down");
    expect(await ask("sign my first clients")).toMatchObject({
      status: "unavailable",
    });
  });
});
