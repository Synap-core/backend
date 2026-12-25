/**
 * The pod's projects reach the structuring model (`availableProjects`), and
 * its pick files a note into one only when it names a project the import sent
 * (decision 99b638b1): an invented id is dropped, never stamped.
 */
import { describe, it, expect } from "vitest";
import {
  deepStructureImportItems,
  type StructureCapableClient,
} from "../import-deep.js";
import type { ImportItem } from "../import-items.js";
import { projectsForImport } from "../item-home.js";

const WS = "11111111-1111-1111-1111-111111111111";
const KNOWN = "44444444-4444-4444-4444-444444444444";
const INVENTED = "99999999-9999-9999-9999-999999999999";

const note = (title: string, body: string): ImportItem => ({
  title,
  path: [],
  metadata: {},
  body,
  links: [],
  labels: [],
});

function clientPicking(pick: string): {
  client: StructureCapableClient;
  hints: unknown[];
} {
  const hints: unknown[] = [];
  return {
    hints,
    client: {
      async structure({ hints: h }) {
        hints.push(h);
        return {
          entities: [
            { tempId: "t1", profileSlug: "task", title: "Ship", confidence: 1 },
          ],
          relations: [],
          targetProjectId: pick,
        };
      },
    },
  };
}

describe("deepStructureImportItems: the pod's projects", () => {
  it("sends them to the model and files the note into the one it names", async () => {
    const { client, hints } = clientPicking(KNOWN);
    const result = await deepStructureImportItems(
      [note("Launch plan", "We ship on Monday")],
      client,
      {
        validSlugs: new Set(["task", "note"]),
        runWorkspaceId: WS,
        availableProjects: [{ id: KNOWN, name: "Launch" }],
      },
      { logger: { warn: () => {} } }
    );
    expect(hints[0]).toMatchObject({
      availableProjects: [{ id: KNOWN, name: "Launch" }],
    });
    const creates = result.operations.filter((o) => o.op === "create_entity");
    expect(creates.length).toBeGreaterThanOrEqual(2);
    for (const op of creates)
      if (op.op === "create_entity") expect(op.projectId).toBe(KNOWN);
  });

  it("drops a project the import did not send (an invented id)", async () => {
    const { client } = clientPicking(INVENTED);
    const result = await deepStructureImportItems(
      [note("Launch plan", "We ship on Monday")],
      client,
      {
        validSlugs: new Set(["task", "note"]),
        runWorkspaceId: WS,
        availableProjects: [{ id: KNOWN, name: "Launch" }],
      },
      { logger: { warn: () => {} } }
    );
    for (const op of result.operations)
      if (op.op === "create_entity") expect(op.projectId).toBeUndefined();
  });
});

describe("deepStructureImportItems: a project of another space is never applied (finding d6f57783)", () => {
  const OTHER_WS = "22222222-2222-2222-2222-222222222222";
  // The S1 case: a vault essay filed into "Soirées Bordeaux", a nightlife
  // map whose home is another space.
  const NIGHTLIFE = "55555555-5555-5555-5555-555555555555";
  const ESSAYS = "66666666-6666-6666-6666-666666666666";
  const POD_WIDE = "77777777-7777-7777-7777-777777777777";
  const offered = [
    { id: NIGHTLIFE, name: "Soirées Bordeaux", spaceIds: [OTHER_WS] },
    { id: ESSAYS, name: "Essays", spaceIds: [OTHER_WS, WS] },
    { id: POD_WIDE, name: "Life", spaceIds: [] },
  ];
  const run = (pick: string, opts: { runWorkspaceId?: string } = {}) =>
    deepStructureImportItems(
      // The note names all three, so only the space rule can drop a pick.
      [note("IA", "Essays, Soirées Bordeaux, Life : un essai sur l'IA")],
      clientPicking(pick).client,
      {
        validSlugs: new Set(["task", "note"]),
        runWorkspaceId: opts.runWorkspaceId ?? WS,
        availableProjects: offered,
      },
      { logger: { warn: () => {} } }
    );
  const projectIds = (ops: Awaited<ReturnType<typeof run>>["operations"]) =>
    ops.flatMap((o) => (o.op === "create_entity" ? [o.projectId] : []));

  it("drops a pick whose project does not span the note's space", async () => {
    const { operations } = await run(NIGHTLIFE);
    expect(projectIds(operations).length).toBeGreaterThan(0);
    for (const id of projectIds(operations)) expect(id).toBeUndefined();
  });

  it("keeps a pick whose project uses the note's space", async () => {
    const { operations } = await run(ESSAYS);
    for (const id of projectIds(operations)) expect(id).toBe(ESSAYS);
  });

  it("keeps a pick of a pod-wide project (it spans no space)", async () => {
    const { operations } = await run(POD_WIDE);
    for (const id of projectIds(operations)) expect(id).toBe(POD_WIDE);
  });

  it("sends the model ids and names only, never the spaces", async () => {
    const { client, hints } = clientPicking(ESSAYS);
    await deepStructureImportItems(
      [note("IA", "Essays : un essai")],
      client,
      {
        validSlugs: new Set(["task", "note"]),
        runWorkspaceId: WS,
        availableProjects: offered,
      },
      { logger: { warn: () => {} } }
    );
    const sent = (hints[0] as { availableProjects: object[] })
      .availableProjects;
    for (const p of sent) expect(p).not.toHaveProperty("spaceIds");
  });
});

describe("deepStructureImportItems: the pick needs evidence from the note", () => {
  const PROJECT = "88888888-8888-8888-8888-888888888888";
  const projectIdsFor = async (item: ImportItem) => {
    const { operations } = await deepStructureImportItems(
      [item],
      clientPicking(PROJECT).client,
      {
        validSlugs: new Set(["task", "note"]),
        runWorkspaceId: WS,
        availableProjects: [{ id: PROJECT, name: "Hashguard" }],
      },
      { logger: { warn: () => {} } }
    );
    const ids = operations.flatMap((o) =>
      o.op === "create_entity" ? [o.projectId] : []
    );
    // The note and the record drawn from it.
    expect(ids).toHaveLength(2);
    return ids;
  };
  const stack = note("Tech stack", "runtime: bun\nframework: NextJS");

  it("drops a pick the note gives no evidence for, on the note and its records", async () => {
    const ids = await projectIdsFor({ ...stack, path: ["2nd Brain", "Info"] });
    expect(ids).toEqual([undefined, undefined]);
  });

  it("is not satisfied by the name inside another word", async () => {
    const ids = await projectIdsFor({ ...stack, body: "Hashguardian notes" });
    expect(ids).toEqual([undefined, undefined]);
  });

  it.each<[string, Partial<ImportItem>]>([
    ["sits in the project's folder", { path: ["Projects", "Hashguard"] }],
    ["sits in its numbered folder", { path: ["3. Hashguard"] }],
    ["is titled by its name", { title: "hashguard" }],
    ["names it in its text", { body: "Stack of HashGuard." }],
    ["wikilinks its note", { links: [{ targetName: "Hashguard" }] }],
    ["names it in frontmatter", { metadata: { project: ["[[Hashguard]]"] } }],
  ])("keeps the pick when the note %s", async (_, evidence) => {
    const ids = await projectIdsFor({ ...stack, ...evidence });
    expect(ids).toEqual([PROJECT, PROJECT]);
  });
});

describe("projectsForImport: what the model is offered", () => {
  const OTHER_WS = "22222222-2222-2222-2222-222222222222";
  const projects = [
    { id: "a", name: "Soirées Bordeaux", spaceIds: [OTHER_WS] },
    { id: "b", name: "Essays", spaceIds: [WS] },
    { id: "c", name: "Uses the space", spaceIds: [OTHER_WS, WS] },
    { id: "d", name: "Pod-wide", spaceIds: [] },
  ];

  it("a run that names its space is offered that space's projects only", () => {
    expect(projectsForImport(projects, WS).map((p) => p.id)).toEqual([
      "b",
      "c",
    ]);
  });

  it("a run that names none is offered every project (each pick is checked per note)", () => {
    expect(projectsForImport(projects, null).map((p) => p.id)).toEqual([
      "a",
      "b",
      "c",
      "d",
    ]);
  });

  it("offers at most 20, newest first as read", () => {
    const many = Array.from({ length: 30 }, (_, k) => ({
      id: `p${k}`,
      name: `P${k}`,
      spaceIds: [WS],
    }));
    expect(projectsForImport(many, WS).map((p) => p.id)).toEqual(
      many.slice(0, 20).map((p) => p.id)
    );
  });
});
