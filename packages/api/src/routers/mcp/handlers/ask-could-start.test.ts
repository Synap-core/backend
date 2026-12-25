/**
 * `couldStart` on an ask reply: said when the words name a template, when the
 * found records have a playbook made for them, or when nothing was found;
 * silent on a plain question. Stubbed: the list read and the record rule
 * (`work-on-things.pglite.test.ts`).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  startables: null as unknown,
  work: undefined as unknown,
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
vi.mock("../../../services/playbooks/work-on-things.js", () => ({
  workOnThings: async (input: { ids: string[] }) => {
    h.asked.push(input.ids);
    return input.ids.length > 0 ? h.work : undefined;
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
const ask = (query: string, sources: unknown[] = [], answered = false) =>
  askCouldStart({ query, userId: "u", sources: sources as never, answered });
/** The hint, or none. A list that was not read fails the test. */
const hint = async (...args: Parameters<typeof ask>) => {
  const said = await ask(...args);
  if (said && "status" in said) throw new Error("the list was not read");
  return said;
};

beforeEach(() => {
  h.startables = { goals: [goal], work: [lead] };
  h.work = undefined;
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
    expect(said).not.toHaveProperty("onTheseRecords");
  });

  it("a record the question names: the playbooks made for it", async () => {
    h.work = { note: "n", playbooks: [{ name: "Qualify a lead" }] };
    const said = await hint("Brumelle, vaut le coup", [
      { substrate: "semantic", id: "e1", title: "Brumelle" },
      { substrate: "procedural", id: "k1", title: "Brumelle runbook" },
      // Found by the search, not what the question is about.
      { substrate: "semantic", id: "e2", title: "Rivemont Conseil" },
    ]);
    expect(said).toEqual({ onTheseRecords: h.work });
    // Only records are read, never a runbook's id.
    expect(h.asked).toEqual([["e1"]]);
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
    expect(said).toMatchObject({
      goals: ["Sign the first clients"],
      work: ["Qualify a lead"],
    });
    expect(said).not.toHaveProperty("fits");
  });

  it("a plain question with an answer is left alone", async () => {
    const found = [{ substrate: "semantic", id: "e2", title: "Paul Revel" }];
    expect(await ask("who runs purchasing", found, true)).toBeUndefined();
  });

  it("found records nobody asked about never replace the list of names", async () => {
    h.work = { note: "n", playbooks: [{ name: "Qualify a lead" }] };
    const found = [{ substrate: "semantic", id: "e2", title: "Paul Revel" }];
    expect(await ask("trouver des prospects", found)).toMatchObject({
      goals: ["Sign the first clients"],
      work: ["Qualify a lead"],
    });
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
