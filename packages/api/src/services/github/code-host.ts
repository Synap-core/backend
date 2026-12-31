/**
 * THE CODE-HOST CONNECTION (finding 63c42dc7, decision 9be20282; plan 388d5136
 * lane A4): the pod's three doors onto its Control Plane's verified connect
 * flow (control-plane-api `src/routes/pod-code-host.ts`). GitHub is the only
 * provider.
 *
 *   CONNECT     `POST /pods/:id/code-host/connect` → the GitHub authorize URL
 *               the person opens (top-level). The CP's confirm page links back
 *               to `https://<pod host><returnPath>`: the pod host's
 *               `/admin/code-host` bounce (apps/api `code-host-bounce.ts`)
 *               sends the browser on to pod admin.
 *   READ        `GET /pods/:id/code-host/connections?podUserId=&include=
 *               repositories` → who is connected and, per installation, the
 *               repositories it covers or `{error}` (GITHUB_MINT_DISABLED
 *               while the CP's mint is off). Never an empty list for a
 *               failed read.
 *   DISCONNECT  `DELETE /pods/:id/code-host/connections` → `{removed}`.
 *
 * Every call is pod-signed (purpose `github`) through the ONE helper the pass
 * uses (`githubControlPlane`, github-pass.ts), and names the signed-in person
 * as `podUserId`: the tRPC doors (`preferences.codeHost*`) refuse every key,
 * an agent's included. A refusal the CP decided keeps its code (`cpCode`,
 * status from `cpRefusalStatus`: 424 for a coded 5xx, as the pass).
 */

import { z } from "zod";
import { readPodEnrollment } from "@synap/database";

import {
  cpRefusalStatus,
  githubControlPlane,
  GithubPassError,
} from "./github-pass.js";

const CP_TIMEOUT_MS = 15_000;

/** Where the CP's confirm page sends the person back (on the POD host). */
export const CODE_HOST_RETURN_PATH = "/admin/code-host";

export type CodeHostErrorCode =
  /** The CP answered a refusal; its own code is `cpCode`. */
  | "CODE_HOST_REFUSED"
  /** The CP did not answer, or answered something that is not the contract. */
  | "CODE_HOST_FAILED";

export class CodeHostError extends Error {
  constructor(
    readonly status: 403 | 424 | 429 | 502,
    readonly code: CodeHostErrorCode,
    message: string,
    /** CODE_HOST_REFUSED: the Control Plane's own code. */
    readonly cpCode: string | null = null
  ) {
    super(message);
    this.name = "CodeHostError";
  }
}

/** A failed repositories read is `{ error }`, never an empty list. */
const repositoriesSchema = z.union([
  z.object({
    selection: z.enum(["all", "selected"]),
    names: z.array(z.string()),
    truncated: z.boolean(),
  }),
  z.object({ error: z.string() }),
]);

const connectionSchema = z.object({
  provider: z.string(),
  host: z.string(),
  installationId: z.string(),
  account: z.object({ login: z.string(), type: z.string() }),
  verifiedAs: z.string(),
  connectedAs: z.string(),
  verifiedAt: z.string(),
  repositories: repositoriesSchema.optional(),
});

/**
 * The CP's read contract (pod-code-host.ts), what pod admin's card reads. The
 * doors' return types are inferred from these schemas (no named alias), so
 * the generated API types print them inline.
 */
export const codeHostConnectionsSchema = z.object({
  connected: z.boolean(),
  connections: z.array(connectionSchema),
});

const connectAnswerSchema = z.object({
  authorizeUrl: z
    .string()
    .url()
    .refine((u) => u.startsWith("https://"), "an https URL"),
  expiresAt: z.string(),
});

const removeAnswerSchema = z.object({ removed: z.number().int().min(0) });

/**
 * No code host is CONFIGURED for this pod (no secure Control Plane, or the pod
 * was never enrolled): there is nothing to read, which is not a failed read.
 * GITHUB_POD_NOT_ENROLLED is also what a broken signing key answers
 * (`githubControlPlane`), so an enrollment record that EXISTS keeps it a
 * failure; an unreadable record throws here and stays one too.
 */
export function isCodeHostNotConfigured(err: unknown): boolean {
  if (!(err instanceof GithubPassError)) return false;
  if (err.code === "GITHUB_NO_CONTROL_PLANE") return true;
  return err.code === "GITHUB_POD_NOT_ENROLLED" && !readPodEnrollment();
}

/** One pod-signed call to the CP's code-host doors; refusals keep their code. */
async function callCodeHost<T>(
  p: {
    method: "GET" | "POST" | "DELETE";
    path: string;
    query?: Record<string, string>;
    body?: unknown;
    timeoutMs?: number;
  },
  schema: z.ZodType<T>
): Promise<T> {
  const cp = await githubControlPlane();
  const url = new URL(
    `${cp.base}/pods/${encodeURIComponent(cp.podId)}/code-host/${p.path}`
  );
  for (const [k, v] of Object.entries(p.query ?? {})) {
    url.searchParams.set(k, v);
  }
  let res: Response;
  try {
    res = await fetch(url, {
      method: p.method,
      headers:
        p.body === undefined
          ? cp.headers
          : { ...cp.headers, "content-type": "application/json" },
      body: p.body === undefined ? undefined : JSON.stringify(p.body),
      signal: AbortSignal.timeout(p.timeoutMs ?? CP_TIMEOUT_MS),
    });
  } catch {
    throw new CodeHostError(
      502,
      "CODE_HOST_FAILED",
      "The Control Plane did not answer. Retry later."
    );
  }
  const body = (await res.json().catch(() => null)) as unknown;
  if (!res.ok) {
    const b = body as { code?: unknown; error?: unknown } | null;
    const cpCode = typeof b?.code === "string" ? b.code : null;
    throw new CodeHostError(
      cpRefusalStatus(res.status, cpCode),
      cpCode ? "CODE_HOST_REFUSED" : "CODE_HOST_FAILED",
      `The Control Plane refused${cpCode ? ` (${cpCode})` : ""}${
        typeof b?.error === "string" ? `: ${b.error}` : "."
      }`,
      cpCode
    );
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new CodeHostError(
      502,
      "CODE_HOST_FAILED",
      "The Control Plane's answer is not the code-host contract."
    );
  }
  return parsed.data;
}

/**
 * Start connecting GitHub for the person: the URL they open (top-level).
 * The CALLER must already be the signed-in person.
 */
export async function startCodeHostConnect(p: {
  podUserId: string;
  /** A pod admin page to come back to (already allow-listed by the caller). */
  returnTo?: string;
}) {
  return callCodeHost(
    {
      method: "POST",
      path: "connect",
      body: {
        podUserId: p.podUserId,
        provider: "github",
        // The CP returns to the pod host's bounce, which sends the browser on
        // to `returnTo` (re-checked there).
        returnPath: p.returnTo
          ? `${CODE_HOST_RETURN_PATH}?returnTo=${encodeURIComponent(p.returnTo)}`
          : CODE_HOST_RETURN_PATH,
      },
    },
    connectAnswerSchema
  );
}

/**
 * The person's connections, with the repositories each one covers unless
 * `repositories: false` (listing them costs the CP one token per installation).
 */
export async function readCodeHostConnections(p: {
  podUserId: string;
  repositories?: boolean;
  timeoutMs?: number;
}) {
  return callCodeHost(
    {
      method: "GET",
      path: "connections",
      query: {
        podUserId: p.podUserId,
        ...(p.repositories === false ? {} : { include: "repositories" }),
      },
      timeoutMs: p.timeoutMs,
    },
    codeHostConnectionsSchema
  );
}

/** Remove the person's connection (one installation, or all of theirs). */
export async function removeCodeHostConnection(p: {
  podUserId: string;
  installationId?: string;
}) {
  return callCodeHost(
    {
      method: "DELETE",
      path: "connections",
      body: {
        podUserId: p.podUserId,
        ...(p.installationId ? { installationId: p.installationId } : {}),
      },
    },
    removeAnswerSchema
  );
}

/** A refusal of either kind, as the status, code and CP code a door answers. */
export function codeHostRefusal(err: unknown): {
  status: number;
  code: string;
  message: string;
  cpCode: string | null;
} | null {
  if (err instanceof CodeHostError) {
    return {
      status: err.status,
      code: err.code,
      message: err.message,
      cpCode: err.cpCode,
    };
  }
  if (err instanceof GithubPassError) {
    return {
      status: err.status,
      code: err.code,
      message: err.message,
      cpCode: err.cpCode,
    };
  }
  return null;
}
