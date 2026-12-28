/**
 * TRIPWIRE `agent-question-one-door` — an agent's room question has ONE code
 * path, `postChannelMessage`. The Hub door `POST /threads/:id/messages` used to
 * carry its own copy of the slot check, the push and the filing beside its own
 * insert; a rule added to one door then missed the other.
 *
 * Source-level: the Hub door calls the service, and names none of the steps a
 * question post owes. Behaviour parity is pinned in `answer-loop.pglite.test.ts`.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { stripComments } from "../../../../scripts/strip-comments.mjs";

const door = stripComments(
  readFileSync(
    join(import.meta.dirname, "../routers/hub-protocol/rest/threads.ts"),
    "utf8"
  ),
  "ts"
);

describe("agent-question-one-door", () => {
  it("the Hub threads door posts an agent question through postChannelMessage", () => {
    expect(door).toMatch(/\bpostChannelMessage\(/);
    for (const step of [
      "checkRoomQuestionSlot",
      "fileRoomQuestionOnSlot",
      "planRoomQuestion",
      "owePlannedRoomQuestion",
    ]) {
      expect(door, step).not.toContain(step);
    }
  });
});
