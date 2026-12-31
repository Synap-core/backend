import { describe, expect, it, vi } from "vitest";
import type { KratosFlow, KratosUiNode } from "../../../lib/kratos-flow";
import { cloudNotice } from "../../../lib/cloud-sign-in";
import { PasskeyCancelled } from "../../../lib/passkey";
import {
  joinFailed,
  joinWithPasskey,
  joinWithSynapCloud,
  orderJoinWays,
  type JoinDeps,
} from "./join-ways";

const input = (name: string, value: string): KratosUiNode => ({
  type: "input",
  group: "default",
  attributes: { name, type: "hidden", value },
});

/** A Kratos v1.3.1 registration flow; step one holds no passkey data. */
function flow(id: string, nodes: KratosUiNode[], messages: string[] = []) {
  return {
    id,
    ui: {
      action: `https://pod.example.com/self-service/registration?flow=${id}`,
      method: "POST",
      nodes: [input("csrf_token", `csrf-${id}`), ...nodes],
      messages: messages.map((text) => ({ type: "error", text })),
    },
  } satisfies KratosFlow;
}
const stepOne = flow("f1", []);
/** What a pod whose Kratos runs Synap Cloud lists: the `cp` provider button. */
const cloudFlow = flow("f1", [
  {
    type: "input",
    group: "oidc",
    attributes: { name: "provider", type: "submit", value: "cp" },
  },
]);
const stepTwo = flow("f1b", [input("passkey_create_data", '{"x":1}')]);

function deps(over: Partial<JoinDeps> = {}): JoinDeps {
  return {
    createFlow: vi.fn(async () => ({ flow: stepOne })),
    submit: vi.fn(async (_f: KratosFlow, body: Record<string, unknown>) =>
      body.method === "profile"
        ? { kind: "flow" as const, flow: stepTwo }
        : body.method === "oidc"
          ? { kind: "redirect" as const, to: "https://api.synap.live/oauth" }
          : {
              kind: "session" as const,
              session: { id: "s", active: true, identity: { id: "i" } },
            }
    ),
    createPasskey: vi.fn(async () => '{"id":"cred"}'),
    ...over,
  };
}

const PASSKEY = {
  token: "tok-1",
  email: "ada@example.com",
  name: "Ada",
  returnTo: "https://admin.lab.pod.synap.live/invite/tok-1",
  placement: "device" as const,
};

describe("joinWithPasskey", () => {
  it("profile step, then the passkey, with the invite in transient_payload", async () => {
    const d = deps();
    expect(await joinWithPasskey(PASSKEY, d)).toEqual({
      kind: "joined",
      signedIn: true,
    });
    expect(d.createFlow).toHaveBeenCalledWith(PASSKEY.returnTo);
    const [profileCall, passkeyCall] = vi.mocked(d.submit).mock.calls;
    expect(profileCall![1]).toEqual({
      method: "profile",
      csrf_token: "csrf-f1",
      traits: { email: "ada@example.com", name: "Ada" },
      transient_payload: { invite_token: "tok-1" },
    });
    // The person's answer reaches the one creation helper.
    expect(d.createPasskey).toHaveBeenCalledWith('{"x":1}', "device", {
      name: "ada@example.com",
      displayName: "Ada",
    });
    expect(passkeyCall![0]).toBe(stepTwo);
    expect(passkeyCall![1]).toEqual({
      method: "passkey",
      csrf_token: "csrf-f1b",
      traits: { email: "ada@example.com", name: "Ada" },
      passkey_register: '{"id":"cred"}',
      transient_payload: { invite_token: "tok-1" },
    });
  });

  it("skips the profile step when the flow already holds the passkey data", async () => {
    const d = deps({ createFlow: vi.fn(async () => ({ flow: stepTwo })) });
    await joinWithPasskey(PASSKEY, d);
    expect(vi.mocked(d.submit).mock.calls.map((c) => c[1].method)).toEqual([
      "passkey",
    ]);
  });

  it("says the gate's refusal in its own words", async () => {
    const refused = flow(
      "f1c",
      [],
      [
        "This invitation was sent to a different email. Use the invited email to join.",
      ]
    );
    const d = deps({
      submit: vi.fn(async (_f: KratosFlow, body: Record<string, unknown>) =>
        body.method === "profile"
          ? { kind: "flow" as const, flow: stepTwo }
          : { kind: "flow" as const, flow: refused }
      ),
    });
    expect(await joinWithPasskey(PASSKEY, d)).toEqual({
      kind: "refused",
      message:
        "This invitation was sent to a different email. Use the invited email to join.",
    });
  });

  it("a dismissed passkey prompt is cancelled, and nothing is submitted", async () => {
    const d = deps({
      createPasskey: vi.fn(async () => {
        throw new PasskeyCancelled();
      }),
    });
    expect(await joinWithPasskey(PASSKEY, d)).toEqual({
      kind: "cancelled",
      detail: null,
    });
    expect(vi.mocked(d.submit).mock.calls.map((c) => c[1].method)).toEqual([
      "profile",
    ]);
  });

  it("a signed-in browser hands back to the page", async () => {
    const d = deps({
      createFlow: vi.fn(async () => ({ existingSession: true as const })),
    });
    expect(await joinWithPasskey(PASSKEY, d)).toEqual({ kind: "signed-in" });
  });

  it("no passkey data after the profile step is a refusal, never a silent no-op", async () => {
    const d = deps({
      submit: vi.fn(async () => ({ kind: "flow" as const, flow: stepOne })),
    });
    const r = await joinWithPasskey(PASSKEY, d);
    expect(r.kind).toBe("refused");
    expect(d.createPasskey).not.toHaveBeenCalled();
  });
});

describe("joinWithSynapCloud", () => {
  const withCloud = (over: Partial<JoinDeps> = {}) =>
    deps({ createFlow: vi.fn(async () => ({ flow: cloudFlow })), ...over });

  it("submits the cp provider with the invite and follows the redirect", async () => {
    const d = withCloud();
    expect(
      await joinWithSynapCloud(
        { token: "tok-1", returnTo: PASSKEY.returnTo },
        d
      )
    ).toEqual({ kind: "redirect", to: "https://api.synap.live/oauth" });
    expect(vi.mocked(d.submit).mock.calls[0]![1]).toEqual({
      method: "oidc",
      provider: "cp",
      csrf_token: "csrf-f1",
      transient_payload: { invite_token: "tok-1" },
    });
  });

  it("passes the invited email as the provider's login_hint, only when clean", async () => {
    const d = withCloud();
    await joinWithSynapCloud(
      { token: "t", returnTo: PASSKEY.returnTo, email: " ada@example.com " },
      d
    );
    expect(vi.mocked(d.submit).mock.calls[0]![1]).toMatchObject({
      upstream_parameters: { login_hint: "ada@example.com" },
    });
    const d2 = withCloud();
    await joinWithSynapCloud(
      { token: "t", returnTo: PASSKEY.returnTo, email: "a@b.c\nx" },
      d2
    );
    expect(vi.mocked(d2.submit).mock.calls[0]![1]).not.toHaveProperty(
      "upstream_parameters"
    );
  });

  it("adds prompt=create only with a clean hint and exactly that value", async () => {
    const d = withCloud();
    await joinWithSynapCloud(
      {
        token: "t",
        returnTo: PASSKEY.returnTo,
        email: "ada@example.com",
        prompt: "create",
      },
      d
    );
    expect(vi.mocked(d.submit).mock.calls[0]![1]).toMatchObject({
      upstream_parameters: { login_hint: "ada@example.com", prompt: "create" },
    });
    const d2 = withCloud();
    await joinWithSynapCloud(
      { token: "t", returnTo: PASSKEY.returnTo, email: "ada@example.com" },
      d2
    );
    expect(vi.mocked(d2.submit).mock.calls[0]![1].upstream_parameters).toEqual({
      login_hint: "ada@example.com",
    });
    const d3 = withCloud();
    await joinWithSynapCloud(
      {
        token: "t",
        returnTo: PASSKEY.returnTo,
        email: "ada\n@example.com",
        prompt: "create",
      },
      d3
    );
    expect(vi.mocked(d3.submit).mock.calls[0]![1]).not.toHaveProperty(
      "upstream_parameters"
    );
  });

  it("a failed submit is a refusal with a way out", async () => {
    const d = withCloud({
      submit: vi.fn(async () => ({
        kind: "error" as const,
        error: { message: "" },
      })),
    });
    expect(
      await joinWithSynapCloud({ token: "t", returnTo: PASSKEY.returnTo }, d)
    ).toEqual({ kind: "refused", message: joinFailed() });
  });

  it("a flow with no Cloud provider is cloud-off, and nothing is submitted", async () => {
    // Kratos' oidc method is off: its flow lists no provider button.
    const d = deps({ createFlow: vi.fn(async () => ({ flow: stepOne })) });
    expect(
      await joinWithSynapCloud({ token: "t", returnTo: PASSKEY.returnTo }, d)
    ).toEqual({ kind: "cloud-off" });
    expect(d.submit).not.toHaveBeenCalled();
  });

  it("a flow that lists other providers but not cp is cloud-off too", async () => {
    const github = flow("f1", [
      {
        type: "input",
        group: "oidc",
        attributes: { name: "provider", type: "submit", value: "github" },
      },
    ]);
    const d = deps({ createFlow: vi.fn(async () => ({ flow: github })) });
    expect(
      await joinWithSynapCloud({ token: "t", returnTo: PASSKEY.returnTo }, d)
    ).toEqual({ kind: "cloud-off" });
  });

  it("Kratos' 404 'disabled by system administrator' on the submit is cloud-off, not a raw error", async () => {
    const d = withCloud({
      submit: vi.fn(async () => ({
        kind: "error" as const,
        error: {
          code: 404,
          message: "The requested resource could not be found",
          reason:
            "This endpoint was disabled by system administrator. Please check your url or contact the system administrator to enable it.",
        },
      })),
    });
    expect(
      await joinWithSynapCloud({ token: "t", returnTo: PASSKEY.returnTo }, d)
    ).toEqual({ kind: "cloud-off" });
  });

  it("any other 404 (an unknown flow) stays a refusal: only 'disabled' means the method is off", async () => {
    const d = withCloud({
      submit: vi.fn(async () => ({
        kind: "error" as const,
        error: { code: 404, message: "", reason: "Unknown flow." },
      })),
    });
    expect(
      (await joinWithSynapCloud({ token: "t", returnTo: PASSKEY.returnTo }, d))
        .kind
    ).toBe("refused");
  });

  it("an already-signed-in browser still re-reads who, before any Cloud check", async () => {
    const d = deps({
      createFlow: vi.fn(async () => ({
        existingSession: {
          id: "s",
          active: true,
          identity: { id: "i" },
        },
      })) as unknown as JoinDeps["createFlow"],
    });
    expect(
      (await joinWithSynapCloud({ token: "t", returnTo: PASSKEY.returnTo }, d))
        .kind
    ).toBe("signed-in");
  });
});

describe("cloudNotice: who is told why Cloud is not offered", () => {
  const off = (reason: string | null) => ({
    available: false,
    issuerUrl: null,
    reason: reason as never,
  });

  it("tells the invitee when the admin turned it off or it is broken", () => {
    expect(cloudNotice(off("turned_off"))).toBe("turned_off");
    expect(cloudNotice(off("sign_in_unavailable"))).toBe("sign_in_unavailable");
  });

  it("says nothing on a pod that never set Cloud up, when it is on, or when the read failed", () => {
    expect(cloudNotice(off("not_configured"))).toBeNull();
    expect(cloudNotice(off("issuer_not_approved"))).toBeNull();
    expect(cloudNotice(off(null))).toBeNull();
    expect(
      cloudNotice({ available: true, issuerUrl: "https://x", reason: null })
    ).toBeNull();
    expect(cloudNotice(null)).toBeNull();
  });
});

describe("orderJoinWays", () => {
  it("leads with Synap Cloud, and chooses it, when the pod offers it", () => {
    expect(orderJoinWays({ passkeyOk: true, cloudSignIn: true })).toEqual({
      ways: ["synap_cloud", "passkey", "password"],
      defaultWay: "synap_cloud",
    });
    expect(orderJoinWays({ passkeyOk: false, cloudSignIn: true })).toEqual({
      ways: ["synap_cloud", "password"],
      defaultWay: "synap_cloud",
    });
  });

  it("falls back to the passkey, then the password, when Cloud is off", () => {
    expect(
      orderJoinWays({ passkeyOk: true, cloudSignIn: false }).defaultWay
    ).toBe("passkey");
    expect(orderJoinWays({ passkeyOk: false, cloudSignIn: false })).toEqual({
      ways: ["password"],
      defaultWay: "password",
    });
  });
});
