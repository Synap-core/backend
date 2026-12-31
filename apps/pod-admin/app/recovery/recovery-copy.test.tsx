/**
 * Recovery + security copy: shared words, fixed sentences, raw detail only
 * behind "Copy details".
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { renderToString } from "react-dom/server";
import {
  RECOVERY_CLOUD_FIRST_COPY,
  RECOVERY_NO_DOORS_COPY,
  operatorResetCommand,
} from "@synap-core/types/account-recovery";
import { NoDoors } from "./RecoveryView";
import {
  RECOVERED_COPY,
  securitySectionOrder,
} from "../(admin)/settings/security/SecurityView";
import {
  recoveryCallDetail,
  redeemFailureMessage,
} from "../../lib/account-recovery";

const APP = join(fileURLToPath(new URL(".", import.meta.url)), "..");

describe("no doors → EXPLAIN with the shared copy and a copyable message", () => {
  const html = renderToString(<NoDoors />);
  it("uses the shared title and body", () => {
    expect(html).toContain(RECOVERY_NO_DOORS_COPY.title);
    expect(html).toContain("Ask whoever runs your pod to reset it.");
  });
  it("offers the message and the command as copy actions", () => {
    expect(html).toContain("Copy message for them");
    expect(html).toContain("Copy reset command");
    expect(html).toContain(
      operatorResetCommand("").replace("<", "&lt;").replace(">", "&gt;")
    );
  });
});

// Contract b64cc9f4, Pod item 6. Catches: a pod whose only way back is a
// Synap Cloud sign-in still leading with the server command.
describe("no doors but Synap Cloud sign-in works → it leads, the command waits", () => {
  const html = renderToString(<NoDoors cloudSignIn />);
  it("leads with Continue with Synap Cloud, then a password in Security", () => {
    expect(html).toContain(RECOVERY_CLOUD_FIRST_COPY.title);
    expect(html).toContain(RECOVERY_CLOUD_FIRST_COPY.action);
    expect(html.indexOf(RECOVERY_CLOUD_FIRST_COPY.action)).toBeLessThan(
      html.indexOf("<details")
    );
  });
  it("puts the server command only under the quiet disclosure", () => {
    const [before, inside] = html.split("<details");
    expect(inside).toContain(RECOVERY_CLOUD_FIRST_COPY.operatorDisclosure);
    expect(inside).toContain("Copy reset command");
    expect(before).not.toContain("Copy reset command");
    expect(before).not.toContain(RECOVERY_NO_DOORS_COPY.title);
  });
  it("one page heading: the operator block steps down to h2", () => {
    expect(html.match(/<h1/g)).toHaveLength(1);
  });
});

describe("just recovered → signing in (the password) leads", () => {
  it("orders signing in first only when recovered; otherwise the ways in lead", () => {
    expect(securitySectionOrder(true)[0]).toBe("sign-in");
    expect(securitySectionOrder(false)[0]).toBe("ways-in");
  });
  it("says what to do and by when", () => {
    expect(RECOVERED_COPY).toBe(
      "You're back in. Set a new password within 15 minutes."
    );
  });
});

describe("failures read as fixed sentences", () => {
  it("a 503 redeem never shows the pod's raw message", () => {
    const v = redeemFailureMessage("recovery_unavailable");
    expect(v.message).not.toMatch(/HTTP|\d{3}|answered/);
    expect(v.failed).toBe(true);
  });
  it("wrong code never says which part was wrong", () => {
    expect(redeemFailureMessage("invalid_code").message).not.toMatch(
      /email is|unknown/i
    );
  });
  it("the detail keeps status, code and message for Copy details", () => {
    expect(
      recoveryCallDetail({
        status: 503,
        error: "recovery_unavailable",
        message: "This pod answered 503.",
      })
    ).toBe("503 · recovery_unavailable · This pod answered 503.");
  });
});

/**
 * Tripwire: neither view puts a caught error's or a failed call's own
 * `.message` on screen (`err.message`, `r.message`, `r.error.message`). Locals
 * that hold OUR fixed sentences (`doorError.message`) are fine. Granularity is
 * the file; it cannot see a raw message laundered through another name.
 */
describe("no raw err.message in recovery/security views", () => {
  const RAW = /\b(?:err|r|r\.error)\.message\b/;
  it("self-check: the pattern still sees the defect", () => {
    expect(RAW.test("err instanceof Error ? err.message : x")).toBe(true);
    expect(RAW.test("`Couldn't load. ${r.message}`")).toBe(true);
    expect(RAW.test("setError(r.error.message ?? 'x')")).toBe(true);
    expect(RAW.test("flow.ui.messages")).toBe(false);
    expect(RAW.test("doorError.message")).toBe(false);
  });
  for (const rel of [
    "recovery/RecoveryView.tsx",
    "(admin)/settings/security/SecurityView.tsx",
    // W5: the passkeys card moved out of SecurityView, shared with pod admin.
    "_lib/passkeys/passkeys-card.tsx",
  ]) {
    it(rel, () => {
      const src = readFileSync(join(APP, rel), "utf8");
      expect(src.length).toBeGreaterThan(5000); // non-vacuity: we read the real view
      const hits = src.split("\n").filter((l) => RAW.test(l));
      expect(hits).toEqual([]);
    });
  }
});
