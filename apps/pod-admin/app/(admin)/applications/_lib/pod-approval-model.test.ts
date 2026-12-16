import { describe, expect, it } from "vitest";
import {
  podApprovalKey,
  podApprovalName,
  podApprovalTarget,
  sortPodApprovals,
} from "./pod-approval-model";

describe("podApprovalTarget — what the one field names", () => {
  it("a URL is a pod app's client id, kept as typed", () => {
    expect(
      podApprovalTarget(
        "  https://menteo.synap.live/.well-known/synap-client.json "
      )
    ).toEqual({
      clientId: "https://menteo.synap.live/.well-known/synap-client.json",
    });
  });

  it("a bare host is where an AI client redirects to, lowercased", () => {
    expect(podApprovalTarget("Claude.ai")).toEqual({
      redirectHost: "claude.ai",
    });
    expect(podApprovalTarget("app.example.com:8443")).toEqual({
      redirectHost: "app.example.com:8443",
    });
  });

  it("a name with no dot and no scheme is a self-registered client's id", () => {
    expect(podApprovalTarget("dcr_8f2a91")).toEqual({ clientId: "dcr_8f2a91" });
  });

  it("nothing typed names nothing", () => {
    expect(podApprovalTarget("   ")).toBeNull();
  });
});

describe("the approvals list", () => {
  const row = (over: Partial<Parameters<typeof podApprovalName>[0]>) => ({
    clientId: null,
    redirectHost: null,
    name: null,
    domain: null,
    lapsed: false,
    ...over,
  });

  it("an approval is named again by its client id, else its redirect host", () => {
    expect(
      podApprovalKey(row({ clientId: "https://a.example/c.json" }))
    ).toEqual({ clientId: "https://a.example/c.json" });
    expect(podApprovalKey(row({ redirectHost: "claude.ai" }))).toEqual({
      redirectHost: "claude.ai",
    });
  });

  it("names an app by its proven domain before the name it gives itself", () => {
    expect(
      podApprovalName(
        row({ domain: "crm.acme.example", name: "Totally Synap" })
      )
    ).toBe("crm.acme.example");
    expect(podApprovalName(row({ name: "Self named" }))).toBe("Self named");
  });

  it("lists the approvals that changed first, then by name", () => {
    const sorted = sortPodApprovals([
      row({ domain: "b.example" }),
      row({ domain: "z.example", lapsed: true }),
      row({ domain: "a.example" }),
    ]);
    expect(sorted.map((r) => r.domain)).toEqual([
      "z.example",
      "a.example",
      "b.example",
    ]);
  });
});
