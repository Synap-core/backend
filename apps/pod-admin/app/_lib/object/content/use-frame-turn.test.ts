/**
 * Which channel a cell's frame may send in (frame contract 34): the PAGE's,
 * and only for a cell that may send as the person; and (contract 53) the
 * command bar's new conversations, only for a cell that declares `chat.send`.
 */
import { describe, expect, it } from "vitest";
import { newConversationTargetFor, turnTargetFor } from "./use-frame-turn";

const CHANNEL = "11111111-1111-4111-8111-111111111111";
const KEY = "cell:synap-renderers:room";
const installed = { trustLevel: "installed", writes: [{ op: "chat.send" }] };

describe("turnTargetFor", () => {
  it("the page's channel, for an installed cell that declares chat.send", () => {
    expect(turnTargetFor(installed, KEY, CHANNEL, false)).toEqual({
      channelId: CHANNEL,
      forCell: KEY,
    });
  });

  it("none on a page that shows no channel", () => {
    expect(turnTargetFor(installed, KEY, null, false)).toBeNull();
    expect(turnTargetFor(installed, KEY, undefined, false)).toBeNull();
  });

  it("none for a cell that does not declare it, or whose row another door rewrote", () => {
    expect(
      turnTargetFor(
        { ...installed, writes: [{ op: "act" }] },
        KEY,
        CHANNEL,
        false
      )
    ).toBeNull();
    expect(
      turnTargetFor({ ...installed, trustLevel: "user" }, KEY, CHANNEL, false)
    ).toBeNull();
    expect(turnTargetFor(null, KEY, CHANNEL, false)).toBeNull();
  });

  it("a local pack's cell sends only while it declares it (its writes turned on for the tab)", () => {
    expect(
      turnTargetFor({ writes: [{ op: "chat.send" }] }, KEY, CHANNEL, true)
    ).toEqual({
      channelId: CHANNEL,
      forCell: KEY,
    });
    // Writes off: the local pack's read dropped them.
    expect(turnTargetFor({ writes: undefined }, KEY, CHANNEL, true)).toBeNull();
  });
});

describe("newConversationTargetFor (the command bar, contract 53)", () => {
  const BAR = "cell:synap-renderers:command-bar";
  const lens = { workspaceId: null, projectId: null };

  it("an installed cell that declares chat.send may start new conversations, in the page's lens, with no page channel", () => {
    expect(newConversationTargetFor(installed, BAR, lens)).toEqual({
      channelId: null,
      newConversation: lens,
      forCell: BAR,
    });
  });

  it("a cell that does not declare chat.send gets none: its turn messages are not answered", () => {
    expect(
      newConversationTargetFor(
        { trustLevel: "installed", writes: [{ op: "run_command" }] },
        BAR,
        lens
      )
    ).toBeNull();
    expect(
      newConversationTargetFor({ trustLevel: "installed" }, BAR, lens)
    ).toBeNull();
    // Rewritten by another door: demoted, it never sends as the person.
    expect(
      newConversationTargetFor({ ...installed, trustLevel: "user" }, BAR, lens)
    ).toBeNull();
    expect(newConversationTargetFor(undefined, BAR, lens)).toBeNull();
  });
});
