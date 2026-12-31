import { describe, it, expect, beforeEach, vi } from "vitest";
import { databaseMock } from "@synap/database/testing";

/**
 * SENDING an approved asks-first plan (`executeApprovedAsksFirstSend`): what
 * the owner approved, and nothing else, once.
 *   - a request: the SSRF check runs AGAIN before any secret is read; the
 *     author's `vault://` references are resolved only now, under the
 *     automation owner; the far side's error is a definite "not sent";
 *   - a post: an explicit channel's scope and an entity room's record are
 *     checked again; the message id is derived from the proposal, so a second
 *     call cannot post twice.
 * The network, the vault and the channel writes are stubbed; the reads of the
 * plan and the order of the checks are the real ones.
 */

const h = vi.hoisted(() => ({
  urlValid: { value: true },
  fetchMock: vi.fn(async () => new Response("ok", { status: 200 })),
  vaultMock: vi.fn(
    async (
      _authored: Record<string, unknown>,
      resolved: Record<string, string>,
      _owner: string
    ) => ({ ...resolved, Authorization: "Bearer resolved-secret" })
  ),
  insertMock: vi.fn(async () => ({ messageId: "m" })),
  scopeOk: { value: true },
  entityOk: { value: true },
}));

vi.mock("@synap/shared-utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/shared-utils")>()),
  validateExternalUrl: vi.fn(() =>
    h.urlValid.value
      ? { valid: true }
      : { valid: false, reason: "private address" }
  ),
  safePublicFetch: h.fetchMock,
}));
vi.mock("../authored-vault-refs.js", () => ({
  resolveAuthoredVaultRefs: h.vaultMock,
}));
vi.mock("../channel-destination.js", () => ({
  assertChannelInRunScope: vi.fn(async () => {
    if (!h.scopeOk.value) throw new Error("out of scope");
  }),
  entityInRunScope: vi.fn(async () => h.entityOk.value),
  openChannelDestination: vi.fn(async () => "room-1"),
}));
vi.mock("@synap/database", (importOriginal) =>
  databaseMock(importOriginal, { insertChannelMessage: h.insertMock })
);

import {
  executeApprovedAsksFirstSend,
  readAsksFirstSendPayload,
} from "../asks-first-send.js";
import { deterministicUuidV5 } from "../deterministic-uuid.js";

const stored = {
  kind: "http",
  step: "webhook",
  method: "POST",
  url: "https://hooks.example.com/in",
  authoredUrl: "https://hooks.example.com/in",
  headers: {
    "Content-Type": "application/json",
    Authorization: "vault://secret-1",
  },
  authoredHeaders: { Authorization: "vault://secret-1" },
  body: '{"hello":"world"}',
  automationId: "auto-1",
  runWorkspaceId: "ws-1",
};

const send = (raw: unknown, proposalId = "proposal-1") => {
  const payload = readAsksFirstSendPayload(raw);
  if (!payload) throw new Error("unreadable plan");
  return executeApprovedAsksFirstSend({
    proposalId,
    payload,
    ownerId: "human-owner",
  });
};

beforeEach(() => {
  h.urlValid.value = true;
  h.scopeOk.value = true;
  h.entityOk.value = true;
  h.fetchMock.mockClear();
  h.fetchMock.mockImplementation(
    async () => new Response("ok", { status: 200 })
  );
  h.vaultMock.mockClear();
  h.insertMock.mockClear();
});

describe("an approved request", () => {
  it("resolves the secret only now, under the owner, and sends the plan once", async () => {
    const outcome = await send(stored);
    expect(outcome).toMatchObject({
      delivered: true,
      result: { statusCode: 200, host: "hooks.example.com" },
    });
    expect(h.vaultMock).toHaveBeenCalledTimes(1);
    expect(h.vaultMock.mock.calls[0]![2]).toBe("human-owner");
    expect(h.fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = h.fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("https://hooks.example.com/in");
    expect(init.method).toBe("POST");
    expect(init.body).toBe('{"hello":"world"}');
    expect((init.headers as Record<string, string>).Authorization).toBe(
      "Bearer resolved-secret"
    );
  });

  it("re-checks the address at approval: refused, no secret read, nothing sent", async () => {
    h.urlValid.value = false;
    const outcome = await send(stored);
    expect(outcome.delivered).toBe(false);
    expect(h.vaultMock).not.toHaveBeenCalled();
    expect(h.fetchMock).not.toHaveBeenCalled();
  });

  it("a refused secret reference sends nothing", async () => {
    h.vaultMock.mockRejectedValueOnce(new Error("refused"));
    const outcome = await send(stored);
    expect(outcome.delivered).toBe(false);
    expect(h.fetchMock).not.toHaveBeenCalled();
  });

  it("the far side's error status is a definite not-sent, said with its host", async () => {
    h.fetchMock.mockImplementation(
      async () =>
        new Response("no", { status: 401, statusText: "Unauthorized" })
    );
    expect(await send(stored)).toEqual({
      delivered: false,
      reason: "hooks.example.com answered 401 Unauthorized",
    });
  });

  it("a plan that reads (GET) or misses its URL is not one this door sends", () => {
    expect(readAsksFirstSendPayload({ ...stored, method: "GET" })).toBeNull();
    expect(readAsksFirstSendPayload({ ...stored, url: "" })).toBeNull();
    expect(
      readAsksFirstSendPayload({ ...stored, automationId: undefined })
    ).toBeNull();
  });
});

describe("an approved channel post", () => {
  const post = {
    kind: "channel_post",
    destination: { kind: "channel", channelId: "c-1" },
    content: "hello",
    metadata: { automationMessage: true },
    automationId: "auto-1",
    runWorkspaceId: "ws-1",
  };

  it("posts once, with an id derived from the proposal", async () => {
    const outcome = await send(post, "proposal-9");
    expect(outcome).toMatchObject({
      delivered: true,
      result: { channelId: "room-1" },
    });
    expect(h.insertMock).toHaveBeenCalledTimes(1);
    expect(h.insertMock.mock.calls[0]).toEqual([
      {
        id: deterministicUuidV5("asks_first_send_post:proposal-9"),
        channelId: "room-1",
        content: "hello",
        metadata: { automationMessage: true },
      },
    ]);
  });

  it("a channel no longer in reach is re-checked at approval: nothing posted", async () => {
    h.scopeOk.value = false;
    expect((await send(post)).delivered).toBe(false);
    expect(h.insertMock).not.toHaveBeenCalled();
  });

  it("a record whose room it was for is gone: nothing posted", async () => {
    h.entityOk.value = false;
    const outcome = await send({
      ...post,
      destination: { kind: "entity_room", entityId: "e-1" },
    });
    expect(outcome.delivered).toBe(false);
    expect(h.insertMock).not.toHaveBeenCalled();
  });
});
