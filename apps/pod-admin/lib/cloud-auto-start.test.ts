import { describe, expect, it } from "vitest";
import { claimCloudAutoStart, cloudSignInBody } from "./cloud-auto-start";
import { autoStartsCloud } from "./login-hint";
import type { KratosFlow } from "./kratos-flow";

const base = {
  hint: "cloud",
  flowId: null,
  refresh: false,
  podCredentialOnly: false,
};

describe("autoStartsCloud", () => {
  it("starts for a fresh sign-in that came from Synap Cloud", () => {
    expect(autoStartsCloud(base)).toBe(true);
  });
  it.each([
    ["no hint", { hint: null }],
    ["another hint", { hint: "password" }],
    ["a flow id (Kratos sent an error or a cancel back)", { flowId: "f1" }],
    ["a re-authentication", { refresh: true }],
    ["a pod-credential-only confirmation", { podCredentialOnly: true }],
  ])("does not start with %s", (_why, over) => {
    expect(autoStartsCloud({ ...base, ...over })).toBe(false);
  });
});

function memory(): Storage {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, v),
  } as Storage;
}

describe("claimCloudAutoStart", () => {
  it("is true once per sign-in, false on Back, reload or a second mount", () => {
    const tab = memory();
    expect(claimCloudAutoStart(tab, "/oauth/consent?state=a")).toBe(true);
    expect(claimCloudAutoStart(tab, "/oauth/consent?state=a")).toBe(false);
    expect(claimCloudAutoStart(tab, "/oauth/consent?state=a")).toBe(false);
  });
  it("a new sign-in (another state) may start once again", () => {
    const tab = memory();
    claimCloudAutoStart(tab, "/oauth/consent?state=a");
    expect(claimCloudAutoStart(tab, "/oauth/consent?state=b")).toBe(true);
  });
  it("storage that is missing, throws or forgets counts as already tried", () => {
    expect(claimCloudAutoStart(null, "k")).toBe(false);
    const throws = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {},
    };
    expect(claimCloudAutoStart(throws, "k")).toBe(false);
    const forgets = { getItem: () => null, setItem: () => {} };
    expect(claimCloudAutoStart(forgets, "k")).toBe(false);
  });
});

const flowWith = (...nodes: Array<Record<string, unknown>>): KratosFlow =>
  ({
    id: "f",
    type: "browser",
    ui: { action: "https://pod/x", method: "POST", nodes },
  }) as unknown as KratosFlow;

describe("cloudSignInBody", () => {
  it("presses the Synap Cloud button with only the hidden fields", () => {
    const flow = flowWith(
      {
        type: "input",
        group: "default",
        attributes: { name: "csrf_token", type: "hidden", value: "tok" },
      },
      {
        type: "input",
        group: "password",
        attributes: { name: "identifier", type: "text", value: "" },
      },
      {
        type: "input",
        group: "oidc",
        attributes: { name: "provider", type: "submit", value: "cp" },
      }
    );
    expect(cloudSignInBody(flow)).toEqual({
      csrf_token: "tok",
      method: "oidc",
      provider: "cp",
    });
  });
  it("is null when the flow offers no Synap Cloud (provider off)", () => {
    expect(
      cloudSignInBody(
        flowWith({
          type: "input",
          group: "password",
          attributes: { name: "identifier", type: "text" },
        })
      )
    ).toBeNull();
  });
});
