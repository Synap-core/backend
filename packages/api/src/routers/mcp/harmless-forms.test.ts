/** Harmless input forms, on the real tools: read, or refused as before. */
import { describe, expect, it, vi } from "vitest";

vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  db: {},
}));

import { resolveDispatch } from "./call-tool.js";
import { parseToolArgs, toolUntimed } from "./define-tool.js";
import { readHarmlessForms } from "./harmless-forms.js";
import { tools } from "./tools/index.js";

const ID = "11111111-2222-4333-8444-555555555555";
const args = (name: string, given: Record<string, unknown>) => {
  const parsed = parseToolArgs(name, given);
  return parsed.ok ? parsed.args : { refused: true };
};

describe("harmless input forms", () => {
  it("a yes sent as text starts the run it asks for", () => {
    const given = { templateId: ID, subjectEntityId: ID };
    expect(
      args("synap_start_session", { ...given, launch: "true" })
    ).toMatchObject({ launch: true });
    expect(
      args("synap_start_session", { ...given, launch: "yes please" })
    ).toEqual({ refused: true });
  });

  it("a launch asked for as text is guarded as the launch it is", () => {
    const at = (launch: unknown) =>
      toolUntimed("synap_start_session", { templateId: ID, launch });
    expect(at(true)).not.toBeNull();
    expect(at("true")).toBe(at(true));
    expect(at("false")).toBe(at(false));
  });

  it("a no sent as text is a no, and an empty text is neither", () => {
    const given = { templateId: ID, subjectEntityId: ID };
    expect(
      args("synap_start_session", { ...given, launch: "false" })
    ).toMatchObject({ launch: false });
    expect(args("synap_start_session", { ...given, launch: "" })).toEqual({
      refused: true,
    });
  });

  it("a list sent as text is read as the list", () => {
    expect(
      args("synap_get_entities", { profileSlug: "lead", fields: '["title"]' })
    ).toMatchObject({ fields: ["title"] });
    expect(
      args("synap_get_entities", { profileSlug: "lead", fields: "[title" })
    ).toEqual({ refused: true });
  });

  it("`id` is the one id the tool requires, at both doors", async () => {
    expect(args("synap_get_entity", { id: ID })).toMatchObject({
      entityId: ID,
    });
    const call = await resolveDispatch(
      { tool: "synap_get_entity", arguments: { id: ID } },
      await tools.list(),
      null,
      async () => (name) => name
    );
    expect(call).toMatchObject({ kind: "run", args: { entityId: ID } });
  });

  it("`id` stays refused where it could be another thing's id", () => {
    const schema = (props: string[]) => ({
      type: "object" as const,
      required: [props[0]!],
      properties: Object.fromEntries(props.map((p) => [p, { type: "string" }])),
    });
    const read = (...props: string[]) =>
      readHarmlessForms({ id: ID }, schema(props));
    expect(read("entityId", "workspaceId", "sessionId")).toEqual({
      entityId: ID,
    });
    // A place is never what a bare id is taken for, alone or beside a thing.
    expect(read("workspaceId")).toEqual({ id: ID });
    expect(read("projectId", "entityId")).toEqual({ id: ID });
    expect(read("entityId", "documentId")).toEqual({ id: ID });
  });

  it("never guesses: two missing ids, an id already given, text that is text", () => {
    const schema = (required: string[]) => ({
      type: "object" as const,
      required,
      properties: {
        aId: { type: "string" },
        bId: { type: "string" },
        note: { type: ["string", "null"] },
        n: { type: "integer" },
      },
    });
    expect(readHarmlessForms({ id: ID }, schema(["aId", "bId"]))).toEqual({
      id: ID,
    });
    expect(readHarmlessForms({ id: ID, aId: "x" }, schema(["aId"]))).toEqual({
      id: ID,
      aId: "x",
    });
    expect(
      readHarmlessForms({ aId: "7", note: "true", n: "7" }, schema(["aId"]))
    ).toEqual({ aId: "7", note: "true", n: 7 });
    expect(readHarmlessForms({ n: "7 days" }, schema([]))).toEqual({
      n: "7 days",
    });
  });
});
