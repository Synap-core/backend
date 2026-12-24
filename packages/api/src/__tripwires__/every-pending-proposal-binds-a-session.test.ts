/**
 * TRIPWIRE — every pending proposal belongs to a session (decision 36d5d901).
 *
 * The one insert door (`pending-proposal-one-door`) binds a row filed with no
 * session, through a binder `@synap/database` cannot import. Two things keep
 * that true and neither is a type: the binder is registered at boot and at api
 * load, and the door binds BEFORE it derives the project (a bound session is
 * `derived`, which the project ladder must see).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(__dirname, "../../../..");
const code = (path: string) =>
  readFileSync(join(ROOT, path), "utf8").replace(
    /\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm,
    ""
  );

describe("every pending proposal binds a session", () => {
  it("the binder is registered at boot", () => {
    expect(code("apps/api/src/process-role/background-starters.ts")).toMatch(
      /registerProposalSessionBinder\(\s*api\.bindProposalToStandingSession\s*\)/
    );
  });

  it("and at api module load", () => {
    expect(code("packages/api/src/utils/permission-check.ts")).toMatch(
      /registerProposalSessionBinder\(\s*bindProposalToStandingSession\s*\)/
    );
  });

  it("the row insert calls it before deriving the project", () => {
    const door = code("packages/database/src/utils/insert-pending-proposal.ts");
    const row = door.slice(
      door.indexOf("async function insertPendingProposalRow(")
    );
    const bind = row.indexOf("await bindProposalSession(");
    const derive = row.indexOf("await deriveProposalProjectId(");
    expect(bind).toBeGreaterThan(-1);
    expect(derive).toBeGreaterThan(bind);
    expect(row).toMatch(/sessionSource: filed\.sessionSource/);
  });
});
