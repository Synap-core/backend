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
  scriptOnceScriptProblem,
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
      useMyLogins: false,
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

  it("a script is printable ASCII, newline and tab only: every look-alike, invisible, bidi or accented character is refused, naming the line and the code point", () => {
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
      // The look-alikes and fillers the first list missed.
      "echo\u00A0hi",
      "echo\u2000hi",
      "echo\u200Ahi",
      "echo\u202Fhi",
      "echo\u3000hi",
      "echo \u2800",
      "echo hi\uFE0F",
      "echo \u00E9",
      "echo \u65E5\u672C",
      "echo \u{1F600}",
    ])
      expect(
        ScriptOnceRequestBodySchema.safeParse({ ...base, script: bad }).success,
        JSON.stringify(bad)
      ).toBe(false);
    expect(
      ScriptOnceRequestBodySchema.safeParse({
        ...base,
        script: 'if true; then\n\techo hi ~ "$X" | tr a-z A-Z\nfi\n',
      }).success
    ).toBe(true);
  });

  it("the refusal names the line and the code point", () => {
    expect(scriptOnceScriptProblem("a\nb\n  c\u00A0d")).toEqual({
      line: 3,
      column: 4,
      codePoint: "U+00A0",
    });
    expect(scriptOnceScriptProblem("echo ok\n")).toBeNull();
    const r = ScriptOnceRequestBodySchema.safeParse({
      ...base,
      script: "echo a\necho\uFE0F b",
    });
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error?.issues)).toMatch(
      /Line 2, column 5: U\+FE0F/
    );
  });

  it("purpose, where to find the key and touches are one plain line: accents fine; no newline, control, bidi, invisible or look-alike space", () => {
    for (const field of ["purpose", "whereToFind"] as const)
      for (const bad of [
        "a\nb",
        "a\u202Eb",
        "a\u200Bb",
        "a\u00A0b",
        "a\u2800b",
        "a\uFE0Fb",
        "a\u{E0100}b",
        "a\u0007b",
        "a\u2028b",
      ])
        expect(
          ScriptOnceRequestBodySchema.safeParse({ ...base, [field]: bad })
            .success,
          `${field} ${JSON.stringify(bad)}`
        ).toBe(false);
    expect(
      ScriptOnceRequestBodySchema.safeParse({ ...base, touches: ["/tmp/a\nb"] })
        .success
    ).toBe(false);
    expect(
      ScriptOnceRequestBodySchema.safeParse({
        ...base,
        purpose:
          "Ouvrir un tunnel \u00E0 l\u2019\u00E9cole (clé API: https://x.test)",
        whereToFind: "Tableau de bord \u2014 jetons d\u2019acc\u00E8s",
        touches: ["/etc/caf\u00E9/config.yml", "r\u00E9seau"],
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

describe("the agent's choice of HOME", () => {
  it("is a boolean the agent may set; anything else is refused", () => {
    expect(
      ScriptOnceRequestBodySchema.parse({ ...base, useMyLogins: true })
        .useMyLogins
    ).toBe(true);
    for (const bad of ["true", 1, null])
      expect(
        ScriptOnceRequestBodySchema.safeParse({ ...base, useMyLogins: bad })
          .success
      ).toBe(false);
  });
  it("the binding is versioned v3 and reads the flag as strictly true", () => {
    const p = {
      scriptSha256: "a".repeat(64),
      interpreter: "sh",
      machineUserId: "m1",
      envName: "X",
      timeoutSeconds: 10,
      useMyLogins: true,
    };
    expect(JSON.parse(scriptOnceBindingInput(p))).toEqual([
      "script_once/v3",
      "a".repeat(64),
      "sh",
      "m1",
      "X",
      10,
      true,
    ]);
    expect(
      scriptOnceBindingInput({
        ...p,
        useMyLogins: undefined as unknown as boolean,
      })
    ).toBe(scriptOnceBindingInput({ ...p, useMyLogins: false }));
  });
});

describe("what the approval is bound to", () => {
  const p = {
    scriptSha256: "a".repeat(64),
    interpreter: "sh",
    machineUserId: "m1",
    envName: "X",
    timeoutSeconds: 10,
    useMyLogins: false,
  };
  it("changes with every part it names", () => {
    const b = scriptOnceBindingInput(p);
    for (const other of [
      { ...p, scriptSha256: "b".repeat(64) },
      { ...p, interpreter: "bash" },
      { ...p, machineUserId: "m2" },
      { ...p, envName: "Y" },
      { ...p, timeoutSeconds: 11 },
      { ...p, useMyLogins: true },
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
