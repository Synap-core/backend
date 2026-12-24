/**
 * `loadAgentDisplayName`: the name a notification shows for an agent, through
 * the real drizzle query on PGlite. The defect: `{{agentName}}` was filled with
 * the agent TYPE, so a Needs-you row read "meta encountered an error".
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { users } from "../schema/users.js";
import { loadAgentDisplayName } from "./agent-display-name.js";

const client = new PGlite();
const db = drizzle(client, { schema: { users } });
const conn = db as unknown as Parameters<typeof loadAgentDisplayName>[1];

beforeAll(async () => {
  await client.exec(`
    create table users (id text, name text, agent_type text);
    insert into users values
      ('named', 'Brand reviewer', 'meta'),
      ('token-named', 'meta', 'meta'),
      ('unnamed', null, 'orchestrator');
  `);
});
afterAll(async () => {
  await client.close();
});

describe("loadAgentDisplayName", () => {
  it("shows the agent's own name, never its type", async () => {
    await expect(
      loadAgentDisplayName({ agentUserId: "named", agentType: "meta" }, conn)
    ).resolves.toBe("Brand reviewer");
  });

  it("an agent named by its type token reads as the roster names the type", async () => {
    const name = await loadAgentDisplayName(
      { agentUserId: "token-named", agentType: "meta" },
      conn
    );
    expect(name).not.toBe("meta");
    expect(name.toLowerCase()).toBe("meta");
  });

  it("an agent with no name falls back to its type, written as a name", async () => {
    await expect(
      loadAgentDisplayName({ agentUserId: "unnamed" }, conn)
    ).resolves.toBe("Orchestrator");
  });

  it("no users row: named from the type, not empty", async () => {
    const name = await loadAgentDisplayName(
      { agentUserId: "ghost", agentType: "orchestrator" },
      conn
    );
    expect(name).toBe("Orchestrator");
  });

  it("nothing to name it by: a plain label, never an empty string", async () => {
    await expect(loadAgentDisplayName({}, conn)).resolves.toBe("An agent");
  });
});
