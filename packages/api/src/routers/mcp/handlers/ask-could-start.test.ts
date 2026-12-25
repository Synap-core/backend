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

beforeEach(() => {
  h.startables = { goals: [goal], work: [lead] };
  h.work = undefined;
  h.asked = [];
});

describe("askCouldStart", () => {
  it("words that name a goal template: it, with the call that starts it", async () => {
    const said = await ask("sign my first clients", [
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

  it("records found: the playbooks made for them, whatever the words", async () => {
    h.work = { note: "n", playbooks: [{ name: "Qualify a lead" }] };
    const said = await ask("vaut le coup", [
      { substrate: "semantic", id: "e1", title: "Brumelle" },
      { substrate: "procedural", id: "k1", title: "A runbook" },
    ]);
    expect(said).toEqual({ onTheseRecords: h.work });
    // Only records are read, never a runbook's id.
    expect(h.asked).toEqual([["e1"]]);
  });

  it("nothing found: the goal templates by name", async () => {
    const said = await ask("promener des chiens");
    expect(said).toMatchObject({
      goals: ["Sign the first clients"],
      work: ["Qualify a lead"],
    });
    expect(said).not.toHaveProperty("fits");
  });

  it("a plain question with an answer is left alone", async () => {
    expect(
      await ask("who runs purchasing", [
        { substrate: "semantic", id: "e2", title: "Paul Revel" },
      ])
    ).toBeUndefined();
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
