/**
 * The console's half of the module door (frame contract v12): a running
 * frame asks for a kit layer (or, from contract 47, the base kit) and gets
 * its text from the per-module read, on its own reply port, only from its
 * own window.
 */
import { describe, expect, it, vi } from "vitest";
import {
  FRAME_MODULE_GET_TYPE,
  FRAME_MODULE_TYPE,
} from "@synap-core/types/cell-bridge";
import {
  MODULE_DOOR_ERRORS,
  answerModuleRequest,
  handleFrameModuleRequest,
  type ReadHostModule,
} from "./frame-module-door";

const SET = "a".repeat(64);
const read: ReadHostModule = vi.fn(async (name: string) => ({
  setSha256: SET,
  modules:
    name === "kit:fences"
      ? { "kit:fences": { source: "export const mermaid = 1;", sha256: "x" } }
      : name === "kit"
        ? { kit: { source: "export const FrameLiveEmbed = 1;", sha256: "y" } }
        : {},
}));

describe("the console's module door", () => {
  it("answers a kit layer with its text, read through the per-module door", async () => {
    await expect(
      answerModuleRequest("7", "kit:fences", SET, read)
    ).resolves.toEqual({
      type: FRAME_MODULE_TYPE,
      id: "7",
      source: "export const mermaid = 1;",
    });
    expect(read).toHaveBeenCalledWith("kit:fences");
  });

  it("a layer the set lacks, another set, or a failed read is an error, never an empty module", async () => {
    await expect(
      answerModuleRequest("1", "kit:nope", SET, read)
    ).resolves.toEqual({
      type: FRAME_MODULE_TYPE,
      id: "1",
      error: MODULE_DOOR_ERRORS.missing("kit:nope"),
    });
    await expect(
      answerModuleRequest("2", "kit:fences", "b".repeat(64), read)
    ).resolves.toEqual({
      type: FRAME_MODULE_TYPE,
      id: "2",
      error: MODULE_DOOR_ERRORS.otherSet,
    });
    const boom: ReadHostModule = async () => {
      throw new Error("HTTP 502");
    };
    await expect(
      answerModuleRequest("3", "kit:fences", null, boom)
    ).resolves.toEqual({
      type: FRAME_MODULE_TYPE,
      id: "3",
      error: MODULE_DOOR_ERRORS.failed("HTTP 502"),
    });
  });

  it("answers only this frame's window, on its port, and only a valid request", async () => {
    const frame = {} as never;
    const other = {} as never;
    const post = vi.fn();
    const ask = { type: FRAME_MODULE_GET_TYPE, id: "9", name: "kit:fences" };
    expect(
      handleFrameModuleRequest(
        { source: other, data: ask },
        frame,
        null,
        read,
        post
      )
    ).toBe(false);
    expect(
      handleFrameModuleRequest(
        { source: frame, data: { ...ask, name: "react" } },
        frame,
        null,
        read,
        post
      )
    ).toBe(false);
    expect(
      handleFrameModuleRequest(
        { source: frame, data: ask },
        frame,
        null,
        read,
        post
      )
    ).toBe(true);
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(post).toHaveBeenCalledWith(frame, {
      type: FRAME_MODULE_TYPE,
      id: "9",
      source: "export const mermaid = 1;",
    });
  });

  it("answers the base kit to a frame that carries none (contract 47: a live view or cell embed)", async () => {
    const frame = {} as never;
    const post = vi.fn();
    expect(
      handleFrameModuleRequest(
        {
          source: frame,
          data: { type: FRAME_MODULE_GET_TYPE, id: "10", name: "kit" },
        },
        frame,
        null,
        read,
        post
      )
    ).toBe(true);
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(post).toHaveBeenCalledWith(frame, {
      type: FRAME_MODULE_TYPE,
      id: "10",
      source: "export const FrameLiveEmbed = 1;",
    });
    expect(read).toHaveBeenCalledWith("kit");
  });
});
