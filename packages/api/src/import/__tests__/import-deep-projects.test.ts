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
