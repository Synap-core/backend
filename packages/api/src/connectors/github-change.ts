/**
 * IS IT TRUE THAT THIS CHANGE MERGED (or closed)? Asked of GitHub itself, for a
 * claim from a source the pod does not trust (`services/dev-loop/
 * ask-after-wait.ts`). The claim only says WHERE to look; what comes back is
 * GitHub's own answer, read by the pod, never the claim made stronger.
 *
 * WHAT A CLAIM CANNOT DO, whoever wrote it:
 *  - choose an address: a strict `owner/name` and a positive number, or nothing
 *    is read ({@link readGithubRepository} builds the rest);
 *  - spend the token budget the pod shares (600 reads an hour): the person's
 *    own list of repositories is read first (kept 5 minutes), and one outside it
 *    asks for no token. At most {@link CHECKS_PER_HOUR} checks a person;
 *  - learn or publish anything of a repository: one the person's connection
 *    does not cover, one that does not exist and one GitHub refuses all read
 *    `unchecked`; and the title, body and branch are kept only when the claim
 *    already carried the same words (the fact lands in the claim's own space,
 *    which others may read).
 */
import { z } from "zod";
import { createLogger } from "@synap-core/core";
import { DEV_LOOP_EVENT_TYPES, checkDevLoopPayload } from "@synap-core/types";
import { apiKeyService } from "../services/api-keys.js";
import {
  isCodeHostNotConfigured,
  readCodeHostConnections,
} from "../services/github/code-host.js";
import { isGithubRepository } from "../services/github/github-pass.js";
import { GithubUnreadable, readGithubRepository } from "./github-read.js";

const logger = createLogger({ module: "github-change" });

const TIMEOUT_MS = 15_000;
const COVERAGE_KEPT_MS = 5 * 60_000;
const COVERAGE_KEPT_MAX = 500;

export type UncheckedWhy =
  /** The person connected no GitHub account. */
  | "not_connected"
  /** Their connection does not reach this repository. */
  | "not_covered"
  /** It does, or may, and GitHub gave no usable answer. */
  | "unreadable";

export interface ChangeFact {
  type: string;
  subjectRef: string;
  data: Record<string, unknown>;
  occurredAt: Date;
}

export type ChangeCheck =
  | { status: "confirmed"; fact: ChangeFact }
  | { status: "denied" }
  /** `transient`: the same question may be answered a little later. */
  | { status: "unchecked"; why: UncheckedWhy; transient: boolean };

type Connections = Awaited<ReturnType<typeof readCodeHostConnections>>;
const kept = new Map<string, { until: number; read: Connections }>();

/** TEST-ONLY: forget the kept lists of repositories. */
export function __resetGithubCoverageForTests(): void {
  kept.clear();
}

async function connectionsOf(userId: string): Promise<Connections> {
  const held = kept.get(userId);
  if (held && Date.now() < held.until) return held.read;
  const read = await readCodeHostConnections({ podUserId: userId });
  if (kept.size >= COVERAGE_KEPT_MAX) kept.clear();
  kept.set(userId, { until: Date.now() + COVERAGE_KEPT_MS, read });
  return read;
}

/** Does the person's own verified connection reach this repository? */
async function coverageOf(
  userId: string,
  repo: string
): Promise<"may_read" | "unknown" | "not_connected" | "not_covered"> {
  let read: Connections;
  try {
    read = await connectionsOf(userId);
  } catch (err) {
    if (isCodeHostNotConfigured(err)) return "not_connected";
    logger.warn({ err }, "github change: the connections could not be read");
    return "unknown";
  }
  if (!read.connected || read.connections.length === 0) return "not_connected";
  const [owner] = repo.toLowerCase().split("/");
  const mine = read.connections.filter(
    (c) => c.account.login.toLowerCase() === owner
  );
  let unsure = false;
  for (const { repositories: r } of mine) {
    if (!r || "error" in r) unsure = true;
    // A list too long to come whole: the Control Plane decides, and gives a
    // token only for a repository the connection reaches.
    else if (
      r.truncated ||
      r.names.some((n) => n.toLowerCase() === repo.toLowerCase())
    )
      return "may_read";
  }
  return unsure ? "unknown" : "not_covered";
}

const repoRef = z.object({ full_name: z.string() });
const changeSchema = z.object({
  number: z.number().int().positive(),
  state: z.enum(["open", "closed"]),
  merged: z.boolean(),
  merged_at: z.string().datetime({ offset: true }).nullable(),
  closed_at: z.string().datetime({ offset: true }).nullable(),
  merge_commit_sha: z.string().nullish(),
  title: z.string().nullish(),
  body: z.string().nullish(),
  head: z.object({
    ref: z.string(),
    sha: z.string(),
    repo: repoRef.nullish(),
  }),
  base: z.object({
    ref: z.string(),
    repo: repoRef.extend({ default_branch: z.string() }),
  }),
});

const unchecked = (why: UncheckedWhy, transient = false): ChangeCheck => ({
  status: "unchecked",
  why,
  transient,
});

/** One question to GitHub at most. Never throws. */
export async function askGithubAboutChange(claim: {
  /** The person whose fact it is: only their connection reads. */
  userId: string;
  says: "merged" | "closed";
  /** The claim's own data: where to look, never what is believed. */
  data: Record<string, unknown>;
}): Promise<ChangeCheck> {
  const { userId, says } = claim;
  const { repo, number } = claim.data;
  if (
    typeof repo !== "string" ||
    !isGithubRepository(repo) ||
    !Number.isSafeInteger(number) ||
    (number as number) <= 0
  ) {
    return unchecked("unreadable");
  }
  const coverage = await coverageOf(userId, repo);
  if (coverage === "not_connected" || coverage === "not_covered") {
    return unchecked(coverage);
  }
  // The list could not be read: no token is asked for a name a claim chose.
  if (coverage === "unknown") return unchecked("unreadable", true);
  if (!apiKeyService.checkRateLimit(userId, "code-host-check")) {
    return unchecked("unreadable", true);
  }
  let answer: unknown;
  try {
    answer = await readGithubRepository(
      { userId, repo },
      `/pulls/${number}`,
      AbortSignal.timeout(TIMEOUT_MS)
    );
  } catch (err) {
    const known = err instanceof GithubUnreadable;
    logger.info(
      { reason: known ? err.message : "no answer" },
      "github change: not checked"
    );
    return unchecked("unreadable", known ? err.transient : true);
  }
  const parsed = changeSchema.safeParse(answer);
  if (
    !parsed.success ||
    parsed.data.number !== number ||
    parsed.data.base.repo.full_name.toLowerCase() !== repo.toLowerCase()
  ) {
    return unchecked("unreadable");
  }
  const change = parsed.data;
  const at =
    says === "merged"
      ? change.merged && change.merged_at
      : change.state === "closed" && !change.merged && change.closed_at;
  if (!at) return { status: "denied" };

  const name = change.base.repo.full_name;
  const same = (key: string, text: string | null | undefined) =>
    text && claim.data[key] === text ? { [key]: text } : {};
  const sha = change.merged ? change.merge_commit_sha : change.head.sha;
  const type =
    says === "merged"
      ? DEV_LOOP_EVENT_TYPES.prMerged
      : DEV_LOOP_EVENT_TYPES.prClosed;
  const data = {
    repo: name,
    number,
    url: `https://github.com/${name}/pull/${number}`,
    ...(sha ? { sha } : {}),
    base: change.base.ref,
    intoDefault: change.base.ref === change.base.repo.default_branch,
    ...same("branch", change.head.ref),
    ...same("title", change.title),
    // A fork's body names no session of this pod's, whoever wrote it there.
    ...(change.head.repo?.full_name.toLowerCase() === name.toLowerCase()
      ? same("body", change.body)
      : {}),
    source: "pod-github-check",
  };
  const contract = checkDevLoopPayload(type, data);
  if (contract.contract && !contract.ok) return unchecked("unreadable");
  return {
    status: "confirmed",
    fact: {
      type,
      subjectRef: `${name}#${number}`,
      data,
      occurredAt: new Date(at),
    },
  };
}
