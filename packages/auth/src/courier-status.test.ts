/**
 * The courier self-report must call the CP email relay (R2) "configured" —
 * that one word is what opens the "Email me a code" recovery door
 * (`/api/account-recovery/doors`) and clears the CP `smtp_unconfigured` issue.
 */
import { afterEach, describe, expect, it } from "vitest";
import { courierStatus } from "./courier-status.js";

const saved = process.env.SMTP_CONNECTION_URI;
afterEach(() => {
  if (saved === undefined) delete process.env.SMTP_CONNECTION_URI;
  else process.env.SMTP_CONNECTION_URI = saved;
});

describe("courierStatus", () => {
  // Catches: the relay URI the CP writes (smtps, resend, port 465) misread as
  // unknown/catchall ⇒ the email door stays hidden on a pod whose mail works.
  it("the CP Resend relay URI is configured", () => {
    process.env.SMTP_CONNECTION_URI =
      "smtps://resend:re_test_123@smtp.resend.com:465";
    expect(courierStatus()).toEqual({
      status: "configured",
      host: "smtp.resend.com",
      scheme: "smtps",
    });
  });

  it("the localhost default is catchall (door hidden)", () => {
    process.env.SMTP_CONNECTION_URI = "smtp://localhost:1025/";
    expect(courierStatus().status).toBe("catchall");
  });

  // Contract b64cc9f4, Pod item 5. Catches: an unset URI read as "unknown",
  // which hid a fresh pod's mail-less courier from the provider's relay
  // (Kratos falls back to smtp://localhost:1025/ when it is unset).
  it("an unset or empty env is the catch-all, never configured", () => {
    delete process.env.SMTP_CONNECTION_URI;
    expect(courierStatus()).toEqual({
      status: "catchall",
      host: null,
      scheme: null,
    });
    process.env.SMTP_CONNECTION_URI = "";
    expect(courierStatus().status).toBe("catchall");
    process.env.SMTP_CONNECTION_URI = "   ";
    expect(courierStatus().status).toBe("catchall");
  });

  it("a malformed URI stays unknown", () => {
    process.env.SMTP_CONNECTION_URI = "not a uri";
    expect(courierStatus().status).toBe("unknown");
  });

  // The report never carries the credential.
  it("never returns the password", () => {
    process.env.SMTP_CONNECTION_URI =
      "smtps://resend:re_secret_value@smtp.resend.com:465";
    expect(JSON.stringify(courierStatus())).not.toContain("re_secret_value");
  });
});
