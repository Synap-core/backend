/**
 * `activity.list` with a `since` reads a WINDOW of what happened and takes
 * THE time cap of its scope (`TIME_READ_CAPS.happened`): a month wide, a
 * quarter for one session or one goal, a year for one object. Past it, a 400
 * that says the cap and how to read more, and nothing is read. Without
 * `since` it is a history paged from now back: no cap.
 *
 * Rows, each ruling out a wrong outcome:
 *  - a wide window of 31 days is read, 32 refused (rules out "no cap");
 *  - a session or a goal reads 93 days, a subject 366 (rules out "one flat
 *    cap for every scope");
 *  - the refusal names the cap and the narrower scope (rules out "a bare
 *    400 the caller cannot act on");
 *  - no `since` reads, whatever `until` says (rules out "a history capped").
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const listSpy = vi.fn();

vi.mock("../services/activity/list-activity.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  listActivity: async (q: unknown) => {
    listSpy(q);
    return { items: [], nextCursor: null };
  },
}));

const { activityRouter } = await import("./activity.js");

const ctx = { userId: "user-1", authenticated: true } as never;
const S = "11111111-1111-4111-8111-111111111111";
const T = "66666666-6666-4666-8666-666666666666";
const E = "22222222-2222-4222-8222-222222222222";
const UNTIL = Date.UTC(2026, 11, 14);
const DAY = 24 * 60 * 60 * 1000;
const span = (days: number) => ({
  since: new Date(UNTIL - days * DAY).toISOString(),
  until: new Date(UNTIL).toISOString(),
});
const list = (input: Record<string, unknown>) =>
  activityRouter.createCaller(ctx).list(input as never);

beforeEach(() => vi.clearAllMocks());

describe("activity.list: a window takes its scope's cap", () => {
  it("wide: 31 days read, 32 refused with the cap and the narrower scopes", async () => {
    await expect(list(span(31))).resolves.toBeTruthy();
    const refused = list(span(32));
    await expect(refused).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(list(span(32))).rejects.toThrow(
      /at most 31 days.*consecutive windows.*sessionId or a trackId \(up to 93 days\) or one subject \(up to 366 days\)/
    );
    expect(listSpy).toHaveBeenCalledTimes(1);
  });

  it("one session or one goal: 93 days read, 94 refused", async () => {
    for (const narrow of [{ sessionId: S }, { trackId: T }]) {
      await expect(list({ ...span(93), ...narrow })).resolves.toBeTruthy();
      await expect(list({ ...span(94), ...narrow })).rejects.toThrow(
        /at most 93 days.*one subject \(up to 366 days\)/
      );
    }
  });

  it("one object: a year read, a day more refused", async () => {
    const subject = { kind: "entity", id: E };
    await expect(list({ ...span(366), subject })).resolves.toBeTruthy();
    await expect(list({ ...span(367), subject })).rejects.toThrow(
      /at most 366 days for its scope: ask for consecutive windows[^,]*\.$/
    );
  });

  it("a `since` with no `until` is a window up to now", async () => {
    const since = new Date(Date.now() - 40 * DAY).toISOString();
    await expect(list({ since })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
  });

  it("no `since`: a history, no cap", async () => {
    await expect(
      list({ until: new Date(UNTIL).toISOString() })
    ).resolves.toBeTruthy();
    await expect(list({})).resolves.toBeTruthy();
    expect(listSpy).toHaveBeenCalledTimes(2);
  });
});
