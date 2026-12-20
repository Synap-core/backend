import { describe, expect, it } from "vitest";
import {
  codeHostLinks,
  MINT_DISABLED,
  type CodeHostConnection,
  type CodeHostRepositories,
} from "./code-host-model";

function conn(repositories?: CodeHostRepositories): CodeHostConnection {
  return {
    provider: "github",
    host: "github.com",
    installationId: "4242",
    account: { login: "acme", type: "Organization" },
    verifiedAs: "org_admin",
    connectedAs: "octocat",
    verifiedAt: "2026-12-19T10:00:00.000Z",
    ...(repositories ? { repositories } : {}),
  };
}
const REPOS: CodeHostRepositories = {
  selection: "selected",
  names: ["acme/api"],
  truncated: false,
};

describe("codeHostLinks: what an agent push needs, link by link", () => {
  it("nothing yet: connection and grant missing, passes cannot be told; the next step is Connect", () => {
    expect(codeHostLinks({ grant: null, connections: [] })).toEqual({
      grant: "missing",
      connection: "missing",
      passes: "unknown",
      next: "connect",
    });
  });

  // Rules out: a pending or failed read drawn as missing (it would invite a
  // second connect) or as ok.
  it("a read that is not known is unknown, never missing or ok", () => {
    expect(codeHostLinks({ grant: undefined, connections: undefined })).toEqual(
      {
        grant: "unknown",
        connection: "unknown",
        passes: "unknown",
        next: null,
      }
    );
  });

  it("connected while passes are off: passes missing, the next step is the grant", () => {
    expect(
      codeHostLinks({
        grant: null,
        connections: [conn({ error: MINT_DISABLED })],
      })
    ).toEqual({
      grant: "missing",
      connection: "ok",
      passes: "missing",
      next: "grant",
    });
  });

  it("connected with its repositories read and a grant: every link holds, no next step", () => {
    expect(
      codeHostLinks({ grant: ["acme/api"], connections: [conn(REPOS)] })
    ).toEqual({ grant: "ok", connection: "ok", passes: "ok", next: null });
  });

  // Rules out: any repositories error read as "passes off" (only the CP's
  // GITHUB_MINT_DISABLED says so) and a failed listing read as "passes on".
  it("another repositories error leaves passes unknown", () => {
    expect(
      codeHostLinks({
        grant: ["acme/api"],
        connections: [conn({ error: "GITHUB_INSTALLATION_GONE" })],
      }).passes
    ).toBe("unknown");
    expect(
      codeHostLinks({ grant: ["acme/api"], connections: [conn()] }).passes
    ).toBe("unknown");
  });

  it("one connection with passes off is enough to say they are off", () => {
    expect(
      codeHostLinks({
        grant: ["acme/api"],
        connections: [conn(REPOS), conn({ error: MINT_DISABLED })],
      }).passes
    ).toBe("missing");
  });

  it("the connection comes before the grant when both are missing", () => {
    expect(codeHostLinks({ grant: null, connections: [] }).next).toBe(
      "connect"
    );
    expect(codeHostLinks({ grant: null, connections: undefined }).next).toBe(
      "grant"
    );
  });
});
