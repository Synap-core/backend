/**
 * The CP's invite notice, tried again: it posts the body the first try sent,
 * and a refusal THROWS so pg-boss retries (a silent return would read as
 * delivered).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { databaseMock } from "@synap/database/testing";

vi.mock("@synap/database", (importOriginal) =>
  databaseMock(importOriginal, {
    podCpAuthHeaders: async () => ({
      via: "pod-jwt",
      headers: { Authorization: "Bearer pod-signed" },
      bearer: "pod-signed",
    }),
  })
);

vi.mock("@synap-core/core/control-plane-url", () => ({
  controlPlaneBaseUrl: () => "https://cp.test",
}));

import {
  handleCpInviteLifecycleRetry,
  CP_INVITE_LIFECYCLE_RETRY_OPTIONS,
} from "./cp-invite-lifecycle-retry.js";

const job = (data: unknown) => ({ id: "job-1", data }) as never;
const DATA = {
  body: { event: "accepted", inviteToken: "t", ownership: { ownerAccess: {} } },
};

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{}", { status: 200 }))
  );
});

describe("cp-invite-lifecycle-retry", () => {
  it("posts the same body, signed, to the CP's lifecycle door", async () => {
    await handleCpInviteLifecycleRetry(job(DATA));
    const [url, init] = vi.mocked(fetch).mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://cp.test/internal/invites/lifecycle");
    expect(JSON.parse(String(init.body))).toEqual(DATA.body);
    expect(init.headers).toMatchObject({ Authorization: "Bearer pod-signed" });
  });

  it("throws on a refusal, so the job is retried", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response("down", { status: 503 })
    );
    await expect(handleCpInviteLifecycleRetry(job(DATA))).rejects.toThrow(
      /503/
    );
  });

  it("does not retry a permanent refusal (404, 409)", async () => {
    for (const status of [404, 409]) {
      vi.mocked(fetch).mockResolvedValueOnce(
        new Response(JSON.stringify({ code: "not_ownership_invite" }), {
          status,
        })
      );
      await expect(
        handleCpInviteLifecycleRetry(job(DATA))
      ).resolves.toBeUndefined();
    }
  });

  it("retries a 408, a 429 and a network error", async () => {
    for (const status of [408, 429]) {
      vi.mocked(fetch).mockResolvedValueOnce(new Response("", { status }));
      await expect(handleCpInviteLifecycleRetry(job(DATA))).rejects.toThrow(
        String(status)
      );
    }
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError("fetch failed"));
    await expect(handleCpInviteLifecycleRetry(job(DATA))).rejects.toThrow();
  });

  it("drops a malformed payload instead of retrying it forever", async () => {
    await expect(
      handleCpInviteLifecycleRetry(job({}))
    ).resolves.toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("retries with backoff, a bounded number of times", () => {
    expect(CP_INVITE_LIFECYCLE_RETRY_OPTIONS).toMatchObject({
      retryLimit: 8,
      retryBackoff: true,
    });
  });
});
