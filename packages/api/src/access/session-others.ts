/**
 * Whether anybody but a session's owner may open it, kept apart from the
 * session read rule (`session-visibility.ts`): that rule is bundled where only
 * the read packages ship, and this one logs.
 */
import { createLogger } from "@synap-core/core";
import { db, eq } from "@synap/database";
import { focusSessions } from "@synap/database/schema";
import { rosterSeats } from "./session-visibility.js";

const logger = createLogger({ module: "session-others" });

/**
 * May anybody but `userId` open this session? Its owner, or a seated person.
 * What cannot be read (the session, its seats) counts as "others may".
 */
export async function othersMayOpenSession(
  sessionId: string,
  userId: string
): Promise<boolean> {
  try {
    const [session] = await db
      .select({ owner: focusSessions.userId })
      .from(focusSessions)
      .where(eq(focusSessions.id, sessionId));
    if (!session || session.owner !== userId) return true;
    const seats = rosterSeats(eq(focusSessions.id, sessionId)).as("seats");
    const seated = await db.select({ memberId: seats.memberId }).from(seats);
    return seated.some((seat) => seat.memberId !== userId);
  } catch (err) {
    logger.warn({ err, sessionId }, "session seats could not be read");
    return true;
  }
}
