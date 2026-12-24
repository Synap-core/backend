/**
 * "Test the connection" on Backups › Add a destination (W2b, ui-design
 * 59dd5907 variant A rev. 2): from the backend, with nothing saved, reach the
 * place, write a test object, read it back, then try to delete it. Each step
 * is said. A delete that works is not a failure but a warning: a key that can
 * delete lets a taken-over pod erase its own copies there (design 427051bd
 * §2).
 *
 *   s3    any S3-compatible provider (B2, R2, Scaleway, AWS, Wasabi), through
 *         the S3 client the backend already depends on;
 *   rest  a restic REST server, through its own endpoints (`/config`,
 *         `/locks/<name>`) with basic auth. A repository that does not exist
 *         yet is created (`POST /?create=true`), as restic's own `init` would
 *         on the first copy: nothing else is kept.
 *
 * Dependencies come in as functions, so every outcome is tested without a
 * network.
 */
import { randomBytes, randomUUID } from "node:crypto";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";

export type DestinationInput =
  | {
      kind: "s3";
      endpoint: string;
      bucket: string;
      /** A folder inside the bucket ("pod" by default). */
      prefix: string;
      region: string | null;
      accessKeyId: string;
      secretAccessKey: string;
    }
  | {
      kind: "rest";
      /** The repository's URL on the server, without user:password. */
      url: string;
      username: string;
      password: string;
    };

export type TestStep = "reach" | "write" | "read" | "delete";

export interface TestStepResult {
  step: TestStep;
  ok: boolean;
  /** What the place answered, when it refused (its own words). */
  detail: string | null;
}

export interface DestinationTest {
  /** Reached, wrote and read back: copies can go there. */
  passed: boolean;
  /** The key could also delete (the warning). */
  canDelete: boolean;
  steps: TestStepResult[];
}

/** The S3 calls the test makes, so a test can stand in for the provider. */
export interface S3Like {
  head(bucket: string): Promise<void>;
  put(bucket: string, key: string, body: string): Promise<void>;
  get(bucket: string, key: string): Promise<string>;
  del(bucket: string, key: string): Promise<void>;
}

export function s3Of(i: Extract<DestinationInput, { kind: "s3" }>): S3Like {
  const client = new S3Client({
    endpoint: i.endpoint,
    region: i.region || "auto",
    forcePathStyle: true,
    credentials: {
      accessKeyId: i.accessKeyId,
      secretAccessKey: i.secretAccessKey,
    },
  });
  return {
    head: async (b) => {
      await client.send(new HeadBucketCommand({ Bucket: b }));
    },
    put: async (b, k, body) => {
      await client.send(
        new PutObjectCommand({ Bucket: b, Key: k, Body: body })
      );
    },
    get: async (b, k) => {
      const r = await client.send(new GetObjectCommand({ Bucket: b, Key: k }));
      return (await r.Body?.transformToString()) ?? "";
    },
    del: async (b, k) => {
      await client.send(new DeleteObjectCommand({ Bucket: b, Key: k }));
    },
  };
}

const said = (err: unknown): string => {
  const e = err as { name?: unknown; message?: unknown } | null;
  const text = [e?.name, e?.message]
    .filter((x): x is string => typeof x === "string" && x.length > 0)
    .join(": ");
  return (text || "no answer").slice(0, 300);
};

function verdict(steps: TestStepResult[]): DestinationTest {
  const ok = (s: TestStep) => steps.find((x) => x.step === s)?.ok === true;
  return {
    passed: ok("reach") && ok("write") && ok("read"),
    canDelete: ok("delete"),
    steps,
  };
}

async function testS3(
  i: Extract<DestinationInput, { kind: "s3" }>,
  s3: S3Like
): Promise<DestinationTest> {
  const steps: TestStepResult[] = [];
  const key = `${i.prefix.replace(/^\/+/, "").replace(/(?<!\/)\/+$/, "") || "pod"}/.synap-test-${randomUUID()}`;
  const body = `synap destination test ${randomUUID()}`;
  const run = async (step: TestStep, f: () => Promise<void>) => {
    try {
      await f();
      steps.push({ step, ok: true, detail: null });
      return true;
    } catch (err) {
      steps.push({ step, ok: false, detail: said(err) });
      return false;
    }
  };
  if (!(await run("reach", () => s3.head(i.bucket)))) return verdict(steps);
  if (!(await run("write", () => s3.put(i.bucket, key, body))))
    return verdict(steps);
  await run("read", async () => {
    const back = await s3.get(i.bucket, key);
    if (back !== body) throw new Error("read back something else");
  });
  await run("delete", () => s3.del(i.bucket, key));
  return verdict(steps);
}

async function testRest(
  i: Extract<DestinationInput, { kind: "rest" }>,
  fetchImpl: typeof fetch
): Promise<DestinationTest> {
  const steps: TestStepResult[] = [];
  const base = i.url.replace(/(?<!\/)\/+$/, "");
  const auth = `Basic ${Buffer.from(`${i.username}:${i.password}`).toString("base64")}`;
  const call = (path: string, init: RequestInit = {}) =>
    fetchImpl(`${base}${path}`, {
      ...init,
      headers: { authorization: auth, ...(init.headers ?? {}) },
      signal: AbortSignal.timeout(15_000),
    });
  const status = (r: Response) => `HTTP ${r.status}`;
  try {
    let r = await call("/config", { method: "HEAD" });
    if (r.status === 404) r = await call("/?create=true", { method: "POST" });
    if (!r.ok) {
      steps.push({ step: "reach", ok: false, detail: status(r) });
      return verdict(steps);
    }
    steps.push({ step: "reach", ok: true, detail: null });
  } catch (err) {
    steps.push({ step: "reach", ok: false, detail: said(err) });
    return verdict(steps);
  }
  const name = randomBytes(32).toString("hex");
  const body = `synap destination test ${name}`;
  const step = async (
    s: TestStep,
    f: () => Promise<Response>,
    check?: (r: Response) => Promise<boolean>
  ) => {
    try {
      const r = await f();
      const ok = r.ok && (check ? await check(r) : true);
      steps.push({ step: s, ok, detail: ok ? null : status(r) });
      return ok;
    } catch (err) {
      steps.push({ step: s, ok: false, detail: said(err) });
      return false;
    }
  };
  if (
    !(await step("write", () =>
      call(`/locks/${name}`, { method: "POST", body })
    ))
  )
    return verdict(steps);
  await step(
    "read",
    () => call(`/locks/${name}`),
    async (r) => (await r.text()) === body
  );
  await step("delete", () => call(`/locks/${name}`, { method: "DELETE" }));
  return verdict(steps);
}

export async function testDestination(
  input: DestinationInput,
  deps: {
    s3?: (i: Extract<DestinationInput, { kind: "s3" }>) => S3Like;
    fetch?: typeof fetch;
  } = {}
): Promise<DestinationTest> {
  return input.kind === "s3"
    ? testS3(input, (deps.s3 ?? s3Of)(input))
    : testRest(input, deps.fetch ?? fetch);
}

/** The restic repository URL for a destination (never with a secret in it). */
export function repositoryOf(input: DestinationInput): string {
  if (input.kind === "rest")
    return `rest:${input.url.replace(/(?<!\/)\/+$/, "")}`;
  const prefix =
    input.prefix.replace(/^\/+/, "").replace(/(?<!\/)\/+$/, "") || "pod";
  return `s3:${input.endpoint.replace(/(?<!\/)\/+$/, "")}/${input.bucket}/${prefix}`;
}

/**
 * Restic's variables for a destination's credentials, as the vault keeps them
 * (one JSON value) and as the host plan hands them to the loop.
 */
export function resticEnvOf(input: DestinationInput): Record<string, string> {
  return input.kind === "s3"
    ? {
        AWS_ACCESS_KEY_ID: input.accessKeyId,
        AWS_SECRET_ACCESS_KEY: input.secretAccessKey,
        ...(input.region ? { AWS_DEFAULT_REGION: input.region } : {}),
      }
    : {
        RESTIC_REST_USERNAME: input.username,
        RESTIC_REST_PASSWORD: input.password,
      };
}

/** The variables restic reads that a destination may carry, and no other. */
export const RESTIC_ENV_KEYS = [
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_DEFAULT_REGION",
  "RESTIC_REST_USERNAME",
  "RESTIC_REST_PASSWORD",
] as const;

/**
 * Restic's variables of one credential value, keeping only the names restic
 * reads for a destination (`RESTIC_ENV_KEYS`): a stored value can never set
 * anything else in the backup loop's environment.
 */
export function resticEnvFromSecret(value: string): Record<string, string> {
  const parsed = JSON.parse(value) as Record<string, unknown>;
  const env: Record<string, string> = {};
  for (const k of RESTIC_ENV_KEYS)
    if (typeof parsed[k] === "string" && parsed[k]) env[k] = parsed[k];
  return env;
}
