/**
 * The passkey offer after a Synap Cloud sign-in: who sees it. Each row names
 * the wrong rule it rules out; the base row is the one account that must.
 */
import { describe, expect, it } from "vitest";
import type { AccountRecoveryStatus } from "@synap-core/types/account-recovery";
import type { RecoveryCall } from "../../../lib/account-recovery";
import {
  cloudPasskeyOffer,
  cloudPasskeySkipKey,
  readCloudPasskeySkip,
  rememberCloudPasskeySkip,
} from "./cloud-passkey-offer";

function status(
  over: {
    session?: Partial<AccountRecoveryStatus["session"]>;
    account?: AccountRecoveryStatus["account"] | null;
  } = {}
): RecoveryCall<AccountRecoveryStatus> {
  const data: AccountRecoveryStatus = {
    recoveryCodes: { set: false, remaining: 0, total: 0, createdAt: null },
    courier: { configured: false, status: "catchall" },
    cloud: { trust: "sign_in", available: true, canEdit: true },
    session: {
      privileged: true,
      cloudOnly: true,
      canManage: true,
      ...over.session,
    },
  };
  if (over.account !== null) {
    data.account = over.account ?? { podHeldFactor: false };
  }
  return { ok: true, data };
}

const offer = (
  s: RecoveryCall<AccountRecoveryStatus>,
  more: { passkeySupported?: boolean; skipped?: boolean } = {}
) =>
  cloudPasskeyOffer({
    status: s,
    passkeySupported: more.passkeySupported ?? true,
    skipped: more.skipped ?? false,
  });

describe("cloudPasskeyOffer", () => {
  it("offers to a fresh Synap Cloud sign-in whose account has no pod-held way in", () => {
    expect(offer(status())).toBe("offer");
  });

  it("not to an account with a password, passkey or codes, even on a Cloud session (rules out 'every Cloud session')", () => {
    expect(offer(status({ account: { podHeldFactor: true } }))).toBe(
      "continue"
    );
  });

  it("not when the pod does not say (an older pod: rules out 'absent = none')", () => {
    expect(offer(status({ account: null }))).toBe("continue");
  });

  it("not after a sign-in at the pod (rules out reading only the account)", () => {
    expect(offer(status({ session: { cloudOnly: false } }))).toBe("continue");
  });

  it("not outside the privileged window: it would need the re-auth this step avoids", () => {
    expect(offer(status({ session: { privileged: false } }))).toBe("continue");
  });

  it("not when the pod's settings guard would refuse the first factor", () => {
    expect(offer(status({ session: { canManage: false } }))).toBe("continue");
  });

  it("not on a browser that cannot create a passkey", () => {
    expect(offer(status(), { passkeySupported: false })).toBe("continue");
  });

  it("not once the person said Not now for this account", () => {
    expect(offer(status(), { skipped: true })).toBe("continue");
  });

  it("a failed status read never holds the way in", () => {
    expect(
      offer({ ok: false, status: 503, error: "network", message: "down" })
    ).toBe("continue");
  });
});

describe("Not now, remembered per account", () => {
  function memory() {
    const map = new Map<string, string>();
    return {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
    };
  }

  it("is read back for the same account only", () => {
    const store = memory();
    rememberCloudPasskeySkip(store, "id-a");
    expect(readCloudPasskeySkip(store, "id-a")).toBe(true);
    expect(readCloudPasskeySkip(store, "id-b")).toBe(false);
    expect(cloudPasskeySkipKey("id-a")).toContain("id-a");
  });

  it("storage that throws reads as not said, and a refused write does not throw", () => {
    const broken = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("full");
      },
    };
    expect(readCloudPasskeySkip(broken, "id-a")).toBe(false);
    expect(() => rememberCloudPasskeySkip(broken, "id-a")).not.toThrow();
  });
});
