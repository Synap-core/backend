/**
 * `number.claim`: hand out the next number of a shared series, once.
 *
 * WHY: parallel workers that each read "the highest number in use" and add
 * one pick the same number, and find out when their work meets (repeated
 * migration numbers, contract numbers and package versions). A claim is made
 * here instead, so two workers asking at once get two numbers.
 *
 * STORE: one `config_settings` row per claim (key `number.claim:<series>`,
 * pod-wide), the general keyed store `http.allow_host` already uses; no table
 * of its own. The rows are plain facts (series, value, what it is for, who),
 * so a later "shared resource" kind can take them over as they are.
 *
 * ATOMIC: a claim reads and writes under a transaction advisory lock on its
 * series, so claims of one series take turns and other series never wait.
 *
 * RULES
 *  - The next number is above BOTH the caller's `floor` (the highest number
 *    already in use where the numbers land) and every number handed out before.
 *    The pod cannot see numbers taken without a claim: the floor is how it
 *    learns of them.
 *  - Asking again for the same thing (`for`) gives the same number back, until
 *    the floor has reached it: then it was used or passed, and a new one is
 *    given.
 *  - A number is never given back or reused. Every row of the series counts,
 *    a revoked one too, and an abandoned claim leaves a gap.
 */
import type { z } from "zod";
import { configSettings, db, drizzleSql, eq } from "@synap/database";
import { VerbRefusal } from "../capabilities/verb-refusal.js";
import type { claimNumberParams, NUMBER_BUMPS } from "./claim-number-params.js";

const KEY_PREFIX = "number.claim:";

type Bump = (typeof NUMBER_BUMPS)[number];

export interface ClaimedNumber {
  status: "claimed";
  series: string;
  for: string;
  /** The number, padded as the floor was (`0574` gives `0575`). */
  value: string;
  /** True when this same work already held the number. */
  alreadyClaimed: boolean;
  /** True on a series' first claim: a new series, or a misspelled one. */
  firstInSeries: boolean;
}

/** What one claim row keeps. */
interface ClaimValue {
  value: string;
  for: string;
  bump: Bump | null;
  sessionId: string | null;
  agentUserId: string | null;
}

const partsOf = (text: string): number[] => text.split(".").map(Number);

function compare(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** The highest number among the claims; null when there is none. */
function highest(claims: ClaimValue[]): number[] | null {
  return claims
    .map((c) => partsOf(c.value))
    .reduce<number[] | null>(
      (top, n) => (top && compare(top, n) >= 0 ? top : n),
      null
    );
}

function next(top: number[], bump: Bump | null): number[] {
  if (bump === null) return [top[0]! + 1];
  const [major, minor, patch] = top as [number, number, number];
  if (bump === "major") return [major + 1, 0, 0];
  if (bump === "minor") return [major, minor + 1, 0];
  return [major, minor, patch + 1];
}

export async function claimNumber(
  input: z.infer<typeof claimNumberParams>,
  who: {
    userId: string;
    agentUserId?: string | null;
    sessionId?: string | null;
    proposalId?: string | null;
  }
): Promise<ClaimedNumber> {
  const floor = partsOf(input.floor);
  const isVersion = floor.length === 3;
  if (isVersion && !input.bump) {
    throw new VerbRefusal(
      "A version needs `bump`: major, minor or patch.",
      "validation"
    );
  }
  if (!isVersion && input.bump) {
    throw new VerbRefusal(
      "`bump` is for versions (floor like 1.10.0); a whole number goes up by one.",
      "validation"
    );
  }
  const bump = input.bump ?? null;
  const key = `${KEY_PREFIX}${input.series}`;
  // `0574` → `0575`; a version is never padded.
  const width = isVersion ? 0 : input.floor.length;
  const shown = (value: string) => value.padStart(width, "0");

  return db.transaction(async (tx) => {
    // Before the read: the next claim of this series reads after this commits.
    await tx.execute(
      drizzleSql`select pg_advisory_xact_lock(hashtext(${key}))`
    );
    const rows = await tx
      .select({ value: configSettings.value })
      .from(configSettings)
      .where(eq(configSettings.key, key));
    const claims = rows.map((r) => r.value as unknown as ClaimValue);

    if (claims.some((c) => partsOf(c.value).length !== floor.length)) {
      throw new VerbRefusal(
        `The series ${input.series} holds ${isVersion ? "whole numbers" : "versions"}, and the floor ${input.floor} is not one.`,
        "validation"
      );
    }

    const firstInSeries = claims.length === 0;
    // Its latest number: an earlier one was already passed when that was given.
    const held = highest(
      claims.filter((c) => c.for === input.for && c.bump === bump)
    );
    if (held && compare(held, floor) > 0) {
      return {
        status: "claimed",
        series: input.series,
        for: input.for,
        value: shown(held.join(".")),
        alreadyClaimed: true,
        firstInSeries,
      };
    }

    const given = highest(claims);
    const top = given && compare(given, floor) > 0 ? given : floor;
    const claim: ClaimValue = {
      value: next(top, bump).join("."),
      for: input.for,
      bump,
      sessionId: who.sessionId ?? null,
      agentUserId: who.agentUserId ?? null,
    };
    await tx.insert(configSettings).values({
      key,
      value: { ...claim },
      scopeKind: "default",
      scopeRef: null,
      capabilityId: null,
      workspaceId: null,
      source: who.proposalId ? `proposal:${who.proposalId}` : "user",
      createdBy: who.userId,
    });
    return {
      status: "claimed",
      series: input.series,
      for: input.for,
      value: shown(claim.value),
      alreadyClaimed: false,
      firstInSeries,
    };
  });
}
