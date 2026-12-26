/**
 * "Sign out everywhere" against a sign-in being made, with REAL concurrency:
 * two transactions on two Postgres connections (DB-gated).
 *
 * PGlite holds one connection, so its suites (`oauth-refresh`,
 * `pod-app.connections`) can only replay an order; they cannot show that the
 * connection's advisory lock makes the two wait for each other. Here
 * `startRefreshFamily` (the end of a code exchange) and
 * `revokeConnectionRefreshTokens` (what ends every sign-in) run at once:
 *   - both wait while another transaction holds the connection's lock;
 *   - in either order, a sign-in approved before the sign-out leaves no live
 *     refresh token.
 *
 * Requires a migrated Postgres (DATABASE_URL), as both of CI's test jobs have.
 * Without one it skips and says so on stderr; under CI (`CI` set, as GitHub
 * does) a database that cannot be reached is a FAILURE, never a silent skip.
 * On another machine, run it as CI does:
 *   DATABASE_URL=postgresql://… pnpm --filter @synap/database migrate
 *   CI=true DATABASE_URL=postgresql://… pnpm --filter @synap/api exec \
 *     vitest run src/services/oauth-sign-out-race.test.ts
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, db, drizzleSql, eq, isNull } from "@synap/database";
import {
  apps,
  oauthAuthorizationCodes,
  oauthRefreshTokens,
  users,
} from "@synap/database/schema";
import {
  revokeConnectionRefreshTokens,
  startRefreshFamily,
} from "../routers/oauth/refresh.js";

const PERSON = randomUUID();
const APP = randomUUID();
const CLIENT = `https://race-${APP}.example.com/client.json`;

async function checkDb(): Promise<boolean> {
  try {
    await db
      .select({ one: drizzleSql`1` })
      .from(oauthRefreshTokens)
      .limit(1);
    return true;
  } catch {
    return false;
  }
}
const dbAvailable = await checkDb();

describe("the sign-out race — live-PG gate", () => {
  it("has its database: required under CI, else the skip is said out loud", () => {
    if (!dbAvailable) {
      console.warn(
        "SKIPPED: oauth-sign-out-race needs a migrated Postgres at DATABASE_URL; the real-concurrency tests did NOT run."
      );
    }
    expect(
      dbAvailable || !process.env.CI,
      "no migrated Postgres at DATABASE_URL: the real-concurrency tests would be skipped"
    ).toBe(true);
  });
});

/** A code this person approved and an exchange has claimed. */
async function claimedCode(): Promise<string> {
  const codeHash = `race-${randomUUID()}`;
  await db.insert(oauthAuthorizationCodes).values({
    codeHash,
    clientId: CLIENT,
    userId: PERSON,
    redirectUri: "https://race.example.com/cb",
    scopes: [],
    codeChallenge: "c",
    appId: APP,
    expiresAt: new Date(Date.now() + 60_000),
    consumedAt: new Date(),
  });
  return codeHash;
}

const signIn = (codeHash: string) =>
  startRefreshFamily(
    { clientId: CLIENT, userId: PERSON, appId: APP },
    { familyId: randomUUID(), codeHash }
  ).then(
    () => "signed-in" as const,
    (err: { code?: string }) => {
      if (err.code !== "invalid_grant") throw err;
      return "refused" as const;
    }
  );

const liveTokens = () =>
  db
    .select({ id: oauthRefreshTokens.id })
    .from(oauthRefreshTokens)
    .where(
      and(
        eq(oauthRefreshTokens.appId, APP),
        isNull(oauthRefreshTokens.revokedAt)
      )
    );

describe.skipIf(!dbAvailable)("sign out everywhere, during a sign-in", () => {
  beforeAll(async () => {
    await db.insert(users).values({
      id: PERSON,
      email: `race-${PERSON}@test.synap`,
      userType: "human",
    });
    await db.insert(apps).values({
      id: APP,
      ownerUserId: PERSON,
      publicId: `app_${APP}`,
      name: `Race ${APP}`,
      mode: "oauth",
      oauthClientId: CLIENT,
    });
  });
  afterAll(async () => {
    await db
      .delete(oauthAuthorizationCodes)
      .where(eq(oauthAuthorizationCodes.appId, APP));
    await db.delete(apps).where(eq(apps.id, APP)); // its tokens cascade
    await db.delete(users).where(eq(users.id, PERSON));
  });

  it("both wait for the connection's lock, held by another transaction", async () => {
    const codeHash = await claimedCode();
    const done: string[] = [];
    let both: Promise<unknown> = Promise.resolve();
    await db.transaction(async (tx) => {
      await tx.execute(
        drizzleSql`select pg_advisory_xact_lock(hashtext(${`oauth-refresh|${APP}`}))`
      );
      both = Promise.all([
        signIn(codeHash).then(() => done.push("sign-in")),
        revokeConnectionRefreshTokens(APP).then(() => done.push("sign-out")),
      ]);
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(done).toEqual([]);
    });
    await both;
    expect(done.sort()).toEqual(["sign-in", "sign-out"]);
    expect(await liveTokens()).toEqual([]);
  });

  it("in either order, no sign-in approved before it is left standing", async () => {
    for (let i = 0; i < 20; i++) {
      const codeHash = await claimedCode();
      const [first, second] =
        i % 2 === 0
          ? [() => signIn(codeHash), () => revokeConnectionRefreshTokens(APP)]
          : [() => revokeConnectionRefreshTokens(APP), () => signIn(codeHash)];
      await Promise.all([first(), second()]);
      expect(await liveTokens(), `round ${i}`).toEqual([]);
    }
  });

  it("CONTROL: with no sign-out, the same sign-in stands", async () => {
    expect(await signIn(await claimedCode())).toBe("signed-in");
    expect(await liveTokens()).toHaveLength(1);
  });
});
