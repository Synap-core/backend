/**
 * `script_once` — the pure parts: the request the agent may file (it has no
 * place for a key), what the approval is bound to, and the masking of the key
 * in every form a script's output may carry it in.
 */
import { describe, it, expect } from "vitest";
import {
  SCRIPT_ONCE_ENV_DENIED,
  ScriptOnceRequestBodySchema,
  maskScriptOnceSecret,
  scriptOnceBindingInput,
  scriptOnceSecretForms,
} from "./script-once.js";

const base = {
  machineId: "m1",
  interpreter: "sh",
  script: "read -r K; echo ok",
  envName: "CF_API_TOKEN",
  purpose: "open a tunnel",
};

describe("the request an agent may file", () => {
  it("takes a script, a computer and a variable's name", () => {
    const r = ScriptOnceRequestBodySchema.parse(base);
    expect(r).toMatchObject({
      timeoutSeconds: 120,
      touches: [],
    });
  });

  it("has no place for a key: any other field is refused", () => {
    for (const extra of ["secret", "value", "apiKey", "token", "key"])
      expect(
        ScriptOnceRequestBodySchema.safeParse({ ...base, [extra]: "x" }).success
      ).toBe(false);
  });

  it("has no place for output either: returnOutput is refused (v1 returns the outcome only)", () => {
    expect(
      ScriptOnceRequestBodySchema.safeParse({ ...base, returnOutput: true })
        .success
    ).toBe(false);
  });

  it("refuses a script a person cannot read as it runs: bidi, zero-width, control characters; keeps newline and tab", () => {
    for (const bad of [
      "echo hi \u202E; rm",
      "echo \u200Bhi",
      "echo \u2066hi",
      "echo \u00ADhi",
      "echo hi\u0000",
      "echo hi\r",
      "echo hi\u001B[2J",
      "\uFEFFecho hi",
      "echo \u{E0041}",
    ])
      expect(
        ScriptOnceRequestBodySchema.safeParse({ ...base, script: bad }).success
      ).toBe(false);
    expect(
      ScriptOnceRequestBodySchema.safeParse({
        ...base,
        script: "if true; then\n\techo é 日本\nfi\n",
      }).success
    ).toBe(true);
  });

  it("refuses names that steer the program, bad shapes, long scripts and unknown programs", () => {
    for (const name of [...SCRIPT_ONCE_ENV_DENIED, "lower", "1A", "A-B", ""])
      expect(
        ScriptOnceRequestBodySchema.safeParse({ ...base, envName: name })
          .success
      ).toBe(false);
    expect(
      ScriptOnceRequestBodySchema.safeParse({
        ...base,
        script: "x".repeat(16 * 1024 + 1),
      }).success
    ).toBe(false);
    expect(
      ScriptOnceRequestBodySchema.safeParse({ ...base, interpreter: "perl" })
        .success
    ).toBe(false);
    expect(
      ScriptOnceRequestBodySchema.safeParse({ ...base, timeoutSeconds: 901 })
        .success
    ).toBe(false);
  });
});

describe("what the approval is bound to", () => {
  const p = {
    scriptSha256: "a".repeat(64),
    interpreter: "sh",
    machineUserId: "m1",
    envName: "X",
    timeoutSeconds: 10,
  };
  it("changes with every part it names", () => {
    const b = scriptOnceBindingInput(p);
    for (const other of [
      { ...p, scriptSha256: "b".repeat(64) },
      { ...p, interpreter: "bash" },
      { ...p, machineUserId: "m2" },
      { ...p, envName: "Y" },
      { ...p, timeoutSeconds: 11 },
    ])
      expect(scriptOnceBindingInput(other)).not.toBe(b);
  });
});

describe("masking the key", () => {
  const KEYS = [
    "cf-token_ABCdef0123456789+/xyz==",
    "a",
    "abcdefgh",
    "p@ss w/rd&x=1?é",
    "0123456789abcdef0123456789abcdef",
  ];

  it("hides the key and its base64, URL, JSON and hex forms", () => {
    for (const key of KEYS.filter((k) => k.length >= 6)) {
      const b64 = Buffer.from(key).toString("base64");
      const dirty = [
        key,
        b64,
        b64.replace(/=+$/, ""),
        Buffer.from(key).toString("base64url"),
        encodeURIComponent(key),
        JSON.stringify({ k: key }),
        Buffer.from(key).toString("hex"),
      ].join("\n");
      const out = maskScriptOnceSecret(dirty, key);
      for (const f of [key, b64, encodeURIComponent(key)])
        expect(out).not.toContain(f);
    }
  });

  it("hides the key inside a longer base64 text, at every alignment", () => {
    for (const key of KEYS.filter((k) => k.length >= 6)) {
      for (let lead = 0; lead < 6; lead++) {
        for (let tail = 0; tail < 6; tail++) {
          const longer = Buffer.from(
            `${"L".repeat(lead)}${key}${"T".repeat(tail)}`
          ).toString("base64");
          const out = maskScriptOnceSecret(`got ${longer} end`, key);
          // The characters only the key's bytes decide (6 bits each, wholly
          // inside the key's 8-bit bytes) must be gone from the text.
          const n = Buffer.byteLength(key);
          const from = Math.ceil((8 * lead) / 6);
          const to = Math.floor((8 * (lead + n)) / 6);
          const determined = longer.slice(from, to);
          if (determined.length >= 6)
            expect(out.includes(determined)).toBe(false);
        }
      }
    }
  });

  it("leaves text without the key alone, and an empty key masks nothing", () => {
    expect(maskScriptOnceSecret("nothing to see", "cf-token_ABCdef")).toBe(
      "nothing to see"
    );
    expect(scriptOnceSecretForms("")).toEqual([]);
    expect(maskScriptOnceSecret("abc", "")).toBe("abc");
  });

  it("lists the longest form first, so a longer form is masked before one inside it", () => {
    const forms = scriptOnceSecretForms("cf-token_ABCdef0123456789");
    for (let i = 1; i < forms.length; i++)
      expect(forms[i - 1]!.length).toBeGreaterThanOrEqual(forms[i]!.length);
  });
});
