/**
 * What a claim can make the pod ask GitHub, and what the answer becomes. Real:
 * the check, the shared read and the `code-host://` credential. Stubbed: the
 * Control Plane (its list of repositories, its mint) and the network door.
 * Cannot see: the real shape of GitHub's answers (from its REST docs).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  repositories: null as unknown,
  connected: true,
  mints: 0,
  sent: [] as string[],
  answer: { status: 200, body: {} as unknown },
}));

vi.mock("@synap/shared-utils", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  safePublicFetch: async (url: string) => {
    h.sent.push(url);
    return new Response(JSON.stringify(h.answer.body), {
      status: h.answer.status,
    });
  },
}));
vi.mock("../services/github/github-pass.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  requestInstallationToken: async (ask: Record<string, unknown>) => {
    h.mints += 1;
    return {
      token: "ghs_test",
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      repositories: ask.repositories,
      permissions: ask.permissions,
    };
  },
}));
vi.mock("../services/github/code-host.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readCodeHostConnections: async () => ({
    connected: h.connected,
    connections: h.connected
      ? [
          {
            account: { login: "Acme", type: "Organization" },
            repositories: h.repositories,
          },
        ]
      : [],
  }),
}));

import { __resetCodeHostTokenCacheForTests } from "./code-host-credential.js";
import {
  __resetGithubCoverageForTests,
  askGithubAboutChange,
} from "./github-change.js";

const change = (over: Record<string, unknown> = {}) => ({
  number: 7,
  state: "closed",
  merged: true,
  merged_at: "2026-12-01T09:30:00Z",
  closed_at: "2026-12-01T09:30:00Z",
  merge_commit_sha: "c".repeat(40),
  title: "The title",
  body: "The body",
  head: { ref: "feat/x", sha: "d".repeat(40), repo: { full_name: "acme/app" } },
  base: {
    ref: "main",
    repo: { full_name: "acme/app", default_branch: "main" },
  },
  ...over,
});
let person = 0;
const ask = (
  data: Record<string, unknown> = {},
  says: "merged" | "closed" = "merged"
) =>
  askGithubAboutChange({
    userId: `person-${person}`,
    says,
    data: { repo: "acme/app", number: 7, ...data },
  });

beforeEach(() => {
  __resetCodeHostTokenCacheForTests();
  __resetGithubCoverageForTests();
  person += 1;
  h.repositories = {
    selection: "selected",
    names: ["acme/app"],
    truncated: false,
  };
  h.connected = true;
  h.mints = 0;
  h.sent = [];
  h.answer = { status: 200, body: change() };
});

describe("where a claim may send the pod", () => {
  it("CONTROL: a covered repository is read once, at GitHub's own address", async () => {
    expect(await ask()).toMatchObject({ status: "confirmed" });
    expect(h.sent).toEqual(["https://api.github.com/repos/acme/app/pulls/7"]);
  });

  it.each([
    [{ repo: "acme/app/../../user" }],
    [{ repo: "acme/.." }],
    [{ repo: "acme/app?x=1" }],
    [{ repo: "evil.test/acme/app" }],
    [{ repo: "acme/app\n" }],
    [{ repo: ["acme/app"] }],
    [{ number: 0 }],
    [{ number: -7 }],
    [{ number: 7.5 }],
    [{ number: "7/files" }],
  ])("nothing is read or minted for %j", async (data) => {
    expect(await ask(data)).toMatchObject({ status: "unchecked" });
    expect(h.sent).toEqual([]);
    expect(h.mints).toBe(0);
  });

  it("a repository the connection does not cover spends no token", async () => {
    for (const repo of ["acme/secret", "other/app"]) {
      expect(await ask({ repo })).toEqual({
        status: "unchecked",
        why: "not_covered",
        transient: false,
      });
    }
    expect(h.mints).toBe(0);
  });

  it("no connection, and a list that could not be read", async () => {
    h.connected = false;
    expect(await ask()).toMatchObject({ why: "not_connected" });
    __resetGithubCoverageForTests();
    h.connected = true;
    h.repositories = { error: "GITHUB_MINT_DISABLED" };
    expect(await ask()).toMatchObject({ why: "unreadable", transient: true });
    expect(h.mints).toBe(0);
  });

  it("a person's checks are capped, so claims cannot spend the shared budget", async () => {
    for (let i = 0; i < 60; i++) await ask();
    expect(h.sent).toHaveLength(60);
    expect(await ask()).toMatchObject({ status: "unchecked", transient: true });
    expect(h.sent).toHaveLength(60);
    // One repository is one token, however many checks.
    expect(h.mints).toBe(1);
  });
});

describe("what the answer becomes", () => {
  it("a merge at GitHub's time, with only the words the claim already carried", async () => {
    const got = await ask({ title: "The title", body: "Something else" });
    if (got.status !== "confirmed") throw new Error(got.status);
    expect(got.fact.occurredAt.toISOString()).toBe("2026-12-01T09:30:00.000Z");
    expect(got.fact.data).toMatchObject({
      title: "The title",
      intoDefault: true,
    });
    expect(got.fact.data).not.toHaveProperty("body");
    expect(got.fact.data).not.toHaveProperty("branch");
  });

  it("a fork's body is left out even when the claim carried it", async () => {
    h.answer.body = change({
      head: { ref: "x", sha: "d".repeat(40), repo: { full_name: "evil/app" } },
    });
    const got = await ask({ body: "The body" });
    if (got.status !== "confirmed") throw new Error(got.status);
    expect(got.fact.data).not.toHaveProperty("body");
  });

  it("a merge into another branch says so", async () => {
    h.answer.body = change({
      base: {
        ref: "dev",
        repo: { full_name: "acme/app", default_branch: "main" },
      },
    });
    expect(await ask()).toMatchObject({
      fact: { data: { base: "dev", intoDefault: false } },
    });
  });

  it("open, or closed without merging: the claim of a merge is false", async () => {
    h.answer.body = change({ merged: false, merged_at: null });
    expect(await ask()).toEqual({ status: "denied" });
    expect(await ask({}, "closed")).toMatchObject({ status: "confirmed" });
    h.answer.body = change({
      state: "open",
      merged: false,
      merged_at: null,
      closed_at: null,
    });
    expect(await ask()).toEqual({ status: "denied" });
    expect(await ask({}, "closed")).toEqual({ status: "denied" });
  });

  it.each([
    [404, false],
    [403, true],
    [429, true],
    [503, true],
  ])(
    "GitHub answers %i: not checked, transient %s",
    async (status, transient) => {
      h.answer = { status, body: {} };
      expect(await ask()).toEqual({
        status: "unchecked",
        why: "unreadable",
        transient,
      });
    }
  );

  it("an answer about another repository or number is no answer", async () => {
    h.answer.body = change({ number: 8 });
    expect(await ask()).toMatchObject({ status: "unchecked" });
    h.answer.body = change({
      base: {
        ref: "main",
        repo: { full_name: "acme/new", default_branch: "main" },
      },
    });
    expect(await ask()).toMatchObject({ status: "unchecked" });
  });
});
