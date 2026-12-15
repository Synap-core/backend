import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isSecretField } from "../app/_lib/object/step-panel/redact";

/**
 * The step panel masks a field by its NAME with its own rule
 * (`app/_lib/object/step-panel/redact.ts`): pod admin cannot import
 * `@synap/api` or `@synap/shared-utils`, where the pod's key rules live. So
 * the words are mirrored, and this pins the mirror: every word the pod's
 * rules name is a secret here too, and a rule that changes turns this red
 * until the panel's rule follows (widen it, then update the text pinned
 * below). The panel's rule is wider on purpose; it is never narrower.
 */

const read = (path: string) =>
  readFileSync(
    fileURLToPath(new URL(`../../../${path}`, import.meta.url)),
    "utf8"
  );

/** The pod's key rules, as written in their homes. */
const POD_RULES: Array<{ file: string; rule: string }> = [
  {
    file: "packages/api/src/utils/redact-secrets.ts",
    rule: "/token|secret|password|passwd|passphrase|private[_-]?key|api[_-]?key|authorization|credential|cookie/i",
  },
  {
    file: "packages/shared-utils/src/redact-secrets.ts",
    rule: "(?:token|secret|password|passwd|passphrase|private[_-]?key|api[_-]?key|credentials?|authorization|cookie)",
  },
];

/** A name for every word of those rules, alone and inside a longer name. */
const NAMES = [
  "token",
  "secret",
  "password",
  "passwd",
  "passphrase",
  "private_key",
  "private-key",
  "privateKey",
  "api_key",
  "api-key",
  "apiKey",
  "authorization",
  "credential",
  "credentials",
  "cookie",
  "client_secret",
  "githubToken",
  "x-api-key",
  "Set-Cookie",
  "npmTokenVaultRef",
];

describe("the step panel's secret names follow the pod's key rules", () => {
  it.each(POD_RULES)("$file still says the rule mirrored here", (r) => {
    expect(read(r.file)).toContain(r.rule);
  });

  it.each(NAMES)("%s is a secret's name in the panel", (name) => {
    expect(isSecretField(name)).toBe(true);
  });

  it("a plain name is not: the rule is not 'hide everything'", () => {
    for (const name of ["author", "outputKey", "sessionId", "title", "url"]) {
      expect(isSecretField(name), name).toBe(false);
    }
  });
});
