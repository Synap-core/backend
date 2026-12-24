import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const restEntitiesPath = fileURLToPath(
  new URL("../routers/hub-protocol/rest/entities.ts", import.meta.url)
);

describe("tripwire: Hub GET /entities/:id uses the canonical entity codec", () => {
  it("does not expose a raw entity row", () => {
    const source = readFileSync(restEntitiesPath, "utf8");
    const getRoute = source.slice(source.indexOf("const getEntityRoute"));
    // The detail codec is the entity codec plus the lean role facets it wears
    // (finding fee32117): still never a raw row.
    expect(getRoute).toContain("schema: WireEntityDetailSchema");
    expect(getRoute).toContain(
      "return c.json({ ...entityToWire(result), facets }, 200)"
    );
  });
});
