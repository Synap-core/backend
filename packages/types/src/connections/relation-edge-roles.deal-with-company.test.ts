import { describe, it, expect } from "vitest";
import { RELATION_EDGE_ROLES } from "./neighbourhood.js";

describe("RELATION_EDGE_ROLES — deal_with_company", () => {
  it("classifies the deal -> company type in the same zone as the contact's deal_for", () => {
    expect(RELATION_EDGE_ROLES.deal_with_company).toBeDefined();
    expect(RELATION_EDGE_ROLES.deal_with_company).toEqual(
      RELATION_EDGE_ROLES.deal_for
    );
  });
});
