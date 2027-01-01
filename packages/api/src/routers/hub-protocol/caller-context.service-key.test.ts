/**
 * The Hub door's caller context carries what a request's key is: the pod's own
 * service key (its AI service, a system key) is marked as such, from the key's
 * stored type; no other key is. A context the server builds is no served tRPC
 * request, so the seat-less write refusal (`guest-containment`) never reads it:
 * the service writes through the Hub as it always has.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getDb: async () => ({}),
}));

import { isServedRequest } from "../../access/guest-containment.js";
import { isPodServiceCaller } from "../../access/pod-access.js";
import { createHubProtocolCallerContext } from "./utils.js";

const contextOf = (keyType: string | undefined) =>
  createHubProtocolCallerContext(
    "system",
    ["hub-protocol.write"],
    null,
    null,
    null,
    undefined,
    keyType
  );

describe("the Hub door's caller context", () => {
  it.each(["is_internal", "system"])(
    "marks a %s key as the pod's service",
    async (keyType) => {
      const ctx = await contextOf(keyType);
      expect(isPodServiceCaller(ctx)).toBe(true);
      // Built inside the server: not a served request, so no seat-less refusal.
      expect(isServedRequest(ctx.req)).toBe(false);
    }
  );

  it.each(["hub_inbound", "user_pat", "agent", undefined])(
    "does not mark a %s key",
    async (keyType) => {
      expect(isPodServiceCaller(await contextOf(keyType))).toBe(false);
    }
  );
});
