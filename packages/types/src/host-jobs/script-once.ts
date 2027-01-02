/**
 * `script_once`: a short script an agent files, that runs ONCE on one named
 * computer with a key the person pastes and the agent never reads.
 *
 *   1. The agent files it (`POST /api/hub/script-once`): script, interpreter,
 *      computer, the variable's name, a time limit. The job exists but is
 *      NEVER leasable until a person approves it.
 *   2. The room shows the script in clear, the computer and a masked field.
 *      The person pastes the key and approves (`scriptOnce.approve`, a person
 *      signed in, never a key, never an auto-approval rule).
 *   3. The computer's runner leases the job (spec: no key), then collects the
 *      key ONCE (`POST /host-jobs/:id/script-secret`, while the job runs, on
 *      the computer the job names) and hands it to the script as the one
 *      variable of the child process only (never an argument, never stdin).
 *   4. The runner finishes with an exit code and a duration. The key is erased
 *      on every end: finished, failed, refused, expired.
 *
 * What the approval covers is {@link scriptOnceBindingInput}: the script's
 * sha256, the interpreter, the exact computer, the variable's name and the
 * time limit. The pod re-checks it at the lease and at the key's collection;
 * the runner re-checks the script's fingerprint. Only the outcome comes back
 * to the agent: a state, an exit code and a duration (no output, v1).
 *
 * HONEST LIMIT ({@link SCRIPT_ONCE_HONEST_LIMIT}, shown on the card and in the
 * docs): the pod never shows the agent the key, but an agent that works on the
 * same computer with the same account is not walled off from it: it can use
 * the computer's own key from the CLI profile to lease the job and collect the
 * key, read the script's environment while it runs, and read what the script
 * wrote. Only a separate account on the computer closes that.
 *
 * Pure (zod only): no database, no Node API. Hashing is the caller's
 * (`createHash("sha256")`), so this file stays usable in a browser.
 */

import { z } from "zod";

/** The programs a script may run under: what the runner looks for on its PATH. */
export const SCRIPT_ONCE_INTERPRETERS = [
  "sh",
  "bash",
  "zsh",
  "node",
  "python3",
] as const;
export type ScriptOnceInterpreter = (typeof SCRIPT_ONCE_INTERPRETERS)[number];

/** A script is short on purpose: the person reads all of it. */
export const SCRIPT_ONCE_MAX_BYTES = 16 * 1024;
export const SCRIPT_ONCE_MAX_TIMEOUT_SECONDS = 900;
export const SCRIPT_ONCE_DEFAULT_TIMEOUT_SECONDS = 120;
/** The key's longest size, in characters. */
export const SCRIPT_ONCE_SECRET_MAX_CHARS = 8 * 1024;
/**
 * A request nobody approved ends after this long. An approved job must be
 * leased AND have its key collected within {@link SCRIPT_ONCE_QUEUED_MINUTES}
 * of the approval (`approved_at`), whatever state it is in; later, no lease and
 * no key are given and the job ends with its key erased.
 */
export const SCRIPT_ONCE_APPROVAL_MINUTES = 30;
export const SCRIPT_ONCE_QUEUED_MINUTES = 30;
/**
 * A job that is running ends at the latest this long after its approval
 * (the start window, the longest time limit, and a margin), whatever its
 * heartbeat says.
 */
export const SCRIPT_ONCE_MAX_AGE_MINUTES =
  SCRIPT_ONCE_QUEUED_MINUTES + SCRIPT_ONCE_MAX_TIMEOUT_SECONDS / 60 + 5;

/**
 * What the card says about the limit, in plain words. The agent never reads the
 * key through the pod, but on the same computer and account it is not walled
 * off from it.
 */
export const SCRIPT_ONCE_HONEST_LIMIT =
  "The pod never shows this key to the agent. But if the agent works on this same computer with the same account as the script, nothing walls it off: it could run Synap with this computer's own key, ask for this job and collect the key itself, read the script's environment while it runs, or read the files and shell history the script leaves. Only a separate account on the computer (or another computer) closes that. Approve only a script you read, for a key you can revoke.";
/**
 * The computer's runner must have been heard from this recently. The pod
 * writes a runner's last-seen time at most every 5 minutes, so the window is
 * twice that: shorter would call a computer that is on "off".
 */
export const SCRIPT_ONCE_RUNNER_SEEN_SECONDS = 10 * 60;
/** The category of the dedicated vault row a job's key lives in. */
export const SCRIPT_ONCE_SECRET_CATEGORY = "script-once";

/** A variable name the child process receives the key under. */
export const SCRIPT_ONCE_ENV_NAME = /^[A-Z_][A-Z0-9_]{0,63}$/;
/** Names no script may take: they steer the program that runs it. */
export const SCRIPT_ONCE_ENV_DENIED = [
  "PATH",
  "HOME",
  "SHELL",
  "IFS",
  "ENV",
  "BASH_ENV",
  "NODE_OPTIONS",
  "PYTHONPATH",
  "PYTHONSTARTUP",
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "DYLD_INSERT_LIBRARIES",
  "DYLD_LIBRARY_PATH",
] as const;

/**
 * A script is printable ASCII, newline and tab, and nothing else (v1): what a
 * person reads is then what runs. Every look-alike, invisible or direction
 * changing character (U+00A0, U+2000-200A, U+202F, U+3000, U+2800, U+FE0F,
 * zero-width, bidi, controls, a carriage return...) is refused, and so is any
 * accent: a script that needs one writes it as an escape. The refusal names the
 * line and the code point so the agent can fix its script.
 */
export const SCRIPT_ONCE_ALLOWED_SCRIPT_CHAR = /^[\x20-\x7E\n\t]$/;

export interface ScriptOnceScriptProblem {
  /** 1-based. */
  line: number;
  /** 1-based, in code points. */
  column: number;
  codePoint: string;
}

/** The first character a script may not hold, or null. */
export function scriptOnceScriptProblem(
  script: string
): ScriptOnceScriptProblem | null {
  let line = 1;
  let column = 0;
  for (const ch of script) {
    column += 1;
    if (ch === "\n") {
      line += 1;
      column = 0;
      continue;
    }
    if (!SCRIPT_ONCE_ALLOWED_SCRIPT_CHAR.test(ch))
      return {
        line,
        column,
        codePoint: `U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`,
      };
  }
  return null;
}

/**
 * What the agent may write in a one-line field (purpose, where to find the
 * key, what it touches): letters (accents too), digits, punctuation, symbols
 * and plain spaces. No newline, control, bidi, zero-width or other invisible
 * character, no no-break or wide space, no variation selector, no filler.
 */
const SCRIPT_ONCE_LINE_TEXT = /^[\p{L}\p{N}\p{P}\p{S}\p{M} ]*$/u;
/** Letters, marks and symbols by class, yet drawn as nothing or as a blank. */
const SCRIPT_ONCE_LINE_BLANKS: readonly (readonly [number, number])[] = [
  [0x034f, 0x034f], // combining grapheme joiner
  [0x115f, 0x1160], // Hangul fillers
  [0x180b, 0x180f], // Mongolian variation selectors
  [0x2800, 0x2800], // blank Braille pattern
  [0x3164, 0x3164], // Hangul filler
  [0xfe00, 0xfe0f], // variation selectors
  [0xffa0, 0xffa0], // halfwidth Hangul filler
  [0xe0100, 0xe01ef], // variation selectors supplement
];

/** Is `text` one visible line of ordinary text? */
export function isScriptOnceLineText(text: string): boolean {
  return (
    SCRIPT_ONCE_LINE_TEXT.test(text) &&
    ![...text].some((ch) => {
      const point = ch.codePointAt(0)!;
      return SCRIPT_ONCE_LINE_BLANKS.some(
        ([from, to]) => point >= from && point <= to
      );
    })
  );
}

const OneLine = (max: number) =>
  z.string().trim().max(max).refine(isScriptOnceLineText, {
    message:
      "Write this on one line, in plain text: no new line, control, direction-changing, zero-width or other invisible character.",
  });

const EnvName = z
  .string()
  .regex(
    SCRIPT_ONCE_ENV_NAME,
    "Use UPPER_CASE letters, digits and underscores."
  )
  .refine((n) => !(SCRIPT_ONCE_ENV_DENIED as readonly string[]).includes(n), {
    message: "That variable steers the program that runs the script.",
  });

/** `POST /api/hub/script-once`: what the agent files. No key, ever. */
export const ScriptOnceRequestBodySchema = z
  .object({
    /** A computer of the person, by id. Never guessed, never replaced. */
    machineId: z.string().min(1).max(200),
    interpreter: z.enum(SCRIPT_ONCE_INTERPRETERS),
    script: z
      .string()
      .min(1)
      .refine(
        (s) => new TextEncoder().encode(s).length <= SCRIPT_ONCE_MAX_BYTES,
        {
          message: `The script is over ${SCRIPT_ONCE_MAX_BYTES} bytes: keep it short enough to read.`,
        }
      )
      .superRefine((s, ctx) => {
        const bad = scriptOnceScriptProblem(s);
        if (bad)
          ctx.addIssue({
            code: "custom",
            message: `Line ${bad.line}, column ${bad.column}: ${bad.codePoint} is not allowed. A script holds printable ASCII, newlines and tabs only, so what a person reads is what runs.`,
          });
      }),
    envName: EnvName,
    timeoutSeconds: z
      .number()
      .int()
      .min(1)
      .max(SCRIPT_ONCE_MAX_TIMEOUT_SECONDS)
      .default(SCRIPT_ONCE_DEFAULT_TIMEOUT_SECONDS),
    /**
     * Does the script run with the person's own HOME (their `gh`, `ssh`,
     * cloud-tool logins and their files in it)? Default false: a private,
     * empty HOME. Part of the approval binding, and the card says which.
     */
    useMyLogins: z.boolean().default(false),
    /** What the key is for, in the person's words. */
    purpose: OneLine(300).refine((v) => v.length > 0, {
      message: "Say what the key is for.",
    }),
    /** Where the person finds the key. */
    whereToFind: OneLine(300).optional(),
    /**
     * Files and addresses the script touches, shown on the card as the AGENT'S
     * OWN CLAIM: nothing checks it against the script. The person reads the
     * script, not this list.
     */
    touches: z
      .array(
        OneLine(200).refine((v) => v.length > 0, {
          message: "Name what it touches.",
        })
      )
      .max(20)
      .default([]),
    /** The room the card and the answer appear in. */
    sessionId: z.string().uuid().optional(),
  })
  .strict();
export type ScriptOnceRequestBody = z.input<typeof ScriptOnceRequestBodySchema>;

/**
 * A `script_once` job's `spec`: the job as the person was shown it. It
 * carries NO key; the key is the runner's to collect, once.
 */
export interface ScriptOnceJobSpec {
  op: "script_once";
  interpreter: ScriptOnceInterpreter;
  script: string;
  /** sha256 hex of the script's UTF-8 bytes. */
  scriptSha256: string;
  envName: string;
  timeoutSeconds: number;
  /** true: the person's real HOME; false: a private empty one. In the binding. */
  useMyLogins: boolean;
  purpose: string;
  whereToFind: string | null;
  touches: string[];
  /** The computer the approval names (the runner checks it is this one). */
  machineUserId: string;
  /** The computer's name when asked, shown on the card. */
  machineName: string | null;
  /** The OS user the computer's runner runs as, null when it names none. */
  seat: string | null;
}

/**
 * The text whose sha256 IS the approval's binding. Changing any part of it
 * is a different approval. Hash it with sha256 (hex) on the caller's side.
 */
export function scriptOnceBindingInput(p: {
  scriptSha256: string;
  interpreter: string;
  machineUserId: string;
  envName: string;
  timeoutSeconds: number;
  useMyLogins: boolean;
}): string {
  return JSON.stringify([
    "script_once/v3",
    p.scriptSha256,
    p.interpreter,
    p.machineUserId,
    p.envName,
    p.timeoutSeconds,
    p.useMyLogins === true,
  ]);
}

/** A leased `script_once` job: no installation, its spec is what was approved. */
export interface LeasedScriptOnceJob {
  id: string;
  kind: "script_once";
  leaseId: string;
  leaseExpiresAt: string;
  heartbeatIntervalSeconds: number;
  attempt: number;
  queuedAt: string;
  installation: null;
  spec: ScriptOnceJobSpec;
  /** sha256 of {@link scriptOnceBindingInput}: what the person approved. */
  approvedBinding: string;
  parameters: Record<string, unknown>;
}

/** `POST /host-jobs/:id/script-secret`: the lease the runner holds. */
export const ScriptOnceSecretBodySchema = z.object({
  leaseId: z.string().uuid(),
});

/**
 * The key, answered ONCE per job, only while the job runs, only to the
 * computer it names. The runner never logs, stores or passes it as an
 * argument.
 */
export interface ScriptOnceSecretAnswer {
  value: string;
}

/** What the runner sends at finish in `output` for a `script_once`. */
export interface ScriptOnceJobOutput {
  exitCode: number | null;
  durationMs: number;
  signal?: string | null;
  timedOut?: boolean;
}

/** Where a request stands, as the agent reads it (`GET /script-once/:id`). */
export const SCRIPT_ONCE_STATES = [
  "awaiting_approval",
  "queued",
  "running",
  "succeeded",
  "failed",
  "refused",
  "expired",
] as const;
export type ScriptOnceState = (typeof SCRIPT_ONCE_STATES)[number];

/** What the agent may know: a state, a code, a duration. Never the key, never output. */
export interface ScriptOnceStatusAnswer {
  id: string;
  state: ScriptOnceState;
  exitCode: number | null;
  durationMs: number | null;
  reason: string | null;
  /** What the agent chose and the person saw on the card. */
  useMyLogins: boolean;
}

// ── Masking ────────────────────────────────────────────────────────────────

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function base64Of(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!;
    const b = bytes[i + 1];
    const c = bytes[i + 2];
    out += B64[a >> 2]!;
    out += B64[((a & 3) << 4) | ((b ?? 0) >> 4)]!;
    out += b === undefined ? "=" : B64[((b & 15) << 2) | ((c ?? 0) >> 6)]!;
    out += c === undefined ? "=" : B64[c & 63]!;
  }
  return out;
}

/**
 * Every form of `value` a script's output may carry it in: as is, in base64
 * (standard and URL-safe, padded or not, at each of the three alignments it
 * takes inside a longer base64 text), percent-encoded, JSON-escaped and hex.
 * Longest first, so a longer form is masked before a shorter one inside it.
 */
export function scriptOnceSecretForms(value: string): string[] {
  if (value === "") return [];
  const forms = new Set<string>([value]);
  const bytes = new TextEncoder().encode(value);
  for (let lead = 0; lead < 3; lead++) {
    const padded = new Uint8Array(lead + bytes.length);
    padded.set(bytes, lead);
    const full = base64Of(padded).replace(/=+$/, "");
    // The leading characters mix in the bytes before the value, and the last
    // ones mix in what follows it: keep only the part the value alone fixes.
    const skip = lead === 0 ? 0 : lead === 1 ? 2 : 3;
    const tail = (bytes.length + lead) % 3 === 0 ? 0 : 1;
    const core = full.slice(skip, full.length - tail);
    if (core.length >= 6) {
      for (const f of [core, core.replace(/\+/g, "-").replace(/\//g, "_")])
        forms.add(f);
    }
    if (lead === 0) {
      const padFull = base64Of(bytes);
      forms.add(padFull);
      forms.add(padFull.replace(/\+/g, "-").replace(/\//g, "_"));
      forms.add(padFull.replace(/=+$/, ""));
      forms.add(
        padFull.replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_")
      );
    }
  }
  forms.add(encodeURIComponent(value));
  forms.add(encodeURI(value));
  forms.add(JSON.stringify(value).slice(1, -1));
  forms.add(Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(""));
  return [...forms]
    .filter((f) => f.length > 0)
    .sort((a, b) => b.length - a.length);
}

export const SCRIPT_ONCE_MASK = "[hidden]";

/** `text` with the key and every encoded form of it replaced. */
export function maskScriptOnceSecret(text: string, value: string): string {
  let out = text;
  for (const form of scriptOnceSecretForms(value))
    out = out.split(form).join(SCRIPT_ONCE_MASK);
  return out;
}
