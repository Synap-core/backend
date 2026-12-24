/**
 * "Test the connection" (W2b) and how a destination becomes a restic
 * repository and credentials.
 *
 * Rows, each ruling out a wrong outcome:
 *  - an S3 key that can read, write and delete: passed, with the can-delete
 *    warning (rules out "a deleting key reads as plain success");
 *  - one that cannot delete: passed, no warning (rules out "a delete refusal
 *    fails the test");
 *  - a bucket it cannot reach: failed at reach, nothing else tried, the
 *    provider's words kept (rules out "write tried on a dead endpoint");
 *  - a read that brings back something else is a failed read;
 *  - a REST server: a missing repository is created, then write, read and
 *    an append-only server's refused delete; a wrong password fails at reach;
 *  - the repository URL never carries a secret, and the credentials hold
 *    restic's names only (rules out "a stored value sets LD_PRELOAD").
 */
import { describe, expect, it } from "vitest";
import {
  repositoryOf,
  resticEnvFromSecret,
  resticEnvOf,
  testDestination,
  type S3Like,
} from "../destination-test.js";

const S3 = {
  kind: "s3" as const,
  endpoint: "https://acc.r2.cloudflarestorage.com/",
  bucket: "pod-backups",
  prefix: "/pod/",
  region: null,
  accessKeyId: "AK1",
  secretAccessKey: "SK1",
};

function fakeS3(over: Partial<S3Like> = {}): S3Like & { keys: string[] } {
  const store = new Map<string, string>();
  const keys: string[] = [];
  return {
    keys,
    head: async () => undefined,
    put: async (_b, k, body) => {
      keys.push(k);
      store.set(k, body);
    },
    get: async (_b, k) => store.get(k) ?? "",
    del: async (_b, k) => {
      store.delete(k);
    },
    ...over,
  };
}

const denied = () =>
  Object.assign(new Error("Access Denied"), { name: "AccessDenied" });

describe("testDestination: S3-compatible", () => {
  it("a key that can delete: passed, with the warning; the test object lives under the prefix", async () => {
    const s3 = fakeS3();
    const t = await testDestination(S3, { s3: () => s3 });
    expect(t.passed).toBe(true);
    expect(t.canDelete).toBe(true);
    expect(t.steps.map((s) => [s.step, s.ok])).toEqual([
      ["reach", true],
      ["write", true],
      ["read", true],
      ["delete", true],
    ]);
    expect(s3.keys[0]).toMatch(/^pod\/\.synap-test-/);
  });

  it("a key that cannot delete: passed, no warning", async () => {
    const t = await testDestination(S3, {
      s3: () =>
        fakeS3({
          del: async () => {
            throw denied();
          },
        }),
    });
    expect(t.passed).toBe(true);
    expect(t.canDelete).toBe(false);
    expect(t.steps.at(-1)).toEqual({
      step: "delete",
      ok: false,
      detail: "AccessDenied: Access Denied",
    });
  });

  it("a bucket it cannot reach: failed at reach, nothing else tried", async () => {
    const s3 = fakeS3({
      head: async () => {
        throw Object.assign(new Error("getaddrinfo ENOTFOUND"), {
          name: "Error",
        });
      },
    });
    const t = await testDestination(S3, { s3: () => s3 });
    expect(t.passed).toBe(false);
    expect(t.steps).toEqual([
      { step: "reach", ok: false, detail: "Error: getaddrinfo ENOTFOUND" },
    ]);
    expect(s3.keys).toEqual([]);
  });

  it("a read that brings back something else is a failed read", async () => {
    const t = await testDestination(S3, {
      s3: () => fakeS3({ get: async () => "else" }),
    });
    expect(t.passed).toBe(false);
    expect(t.steps.find((s) => s.step === "read")?.ok).toBe(false);
  });
});

describe("testDestination: a restic REST server", () => {
  const REST = {
    kind: "rest" as const,
    url: "https://nas.example:8000/pod/",
    username: "me",
    password: "pw",
  };
  function server(opts: { appendOnly?: boolean; wrongPassword?: boolean }) {
    const files = new Map<string, string>();
    let created = false;
    const calls: string[] = [];
    const f = async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      const method = init?.method ?? "GET";
      calls.push(`${method} ${u.replace("https://nas.example:8000/pod", "")}`);
      const auth = (init?.headers as Record<string, string>)?.authorization;
      const good = `Basic ${Buffer.from("me:pw").toString("base64")}`;
      if (opts.wrongPassword || auth !== good)
        return new Response(null, { status: 401 });
      if (u.endsWith("/config"))
        return new Response(null, { status: created ? 200 : 404 });
      if (u.endsWith("/?create=true")) {
        created = true;
        return new Response(null, { status: 200 });
      }
      const path = u.split("/pod")[1];
      if (method === "POST") {
        files.set(path, String(init?.body));
        return new Response(null, { status: 200 });
      }
      if (method === "DELETE")
        return new Response(null, { status: opts.appendOnly ? 403 : 200 });
      return new Response(files.get(path) ?? "", { status: 200 });
    };
    return { f: f as typeof fetch, calls };
  }

  it("a missing repository is created, then write and read; an append-only delete refusal is no warning", async () => {
    const s = server({ appendOnly: true });
    const t = await testDestination(REST, { fetch: s.f });
    expect(t.passed).toBe(true);
    expect(t.canDelete).toBe(false);
    expect(s.calls.slice(0, 2)).toEqual(["HEAD /config", "POST /?create=true"]);
    expect(s.calls[2]).toMatch(/^POST \/locks\/[0-9a-f]{64}$/);
  });

  it("a wrong password fails at reach", async () => {
    const t = await testDestination(REST, {
      fetch: server({ wrongPassword: true }).f,
    });
    expect(t).toEqual({
      passed: false,
      canDelete: false,
      steps: [{ step: "reach", ok: false, detail: "HTTP 401" }],
    });
  });
});

describe("a destination as restic sees it", () => {
  it("the repository URL carries no secret; the credentials carry restic's names", () => {
    expect(repositoryOf(S3)).toBe(
      "s3:https://acc.r2.cloudflarestorage.com/pod-backups/pod"
    );
    expect(
      repositoryOf({
        kind: "rest",
        url: "https://nas.example:8000/pod/",
        username: "me",
        password: "pw",
      })
    ).toBe("rest:https://nas.example:8000/pod");
    expect(resticEnvOf(S3)).toEqual({
      AWS_ACCESS_KEY_ID: "AK1",
      AWS_SECRET_ACCESS_KEY: "SK1",
    });
  });

  it("a stored value keeps restic's names only", () => {
    expect(
      resticEnvFromSecret(
        JSON.stringify({
          AWS_ACCESS_KEY_ID: "AK1",
          LD_PRELOAD: "/evil.so",
          RESTIC_REST_PASSWORD: 3,
        })
      )
    ).toEqual({ AWS_ACCESS_KEY_ID: "AK1" });
  });
});
