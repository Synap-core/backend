import { describe, expect, it } from "vitest";
import {
  FRAME_MODULE_GET_TYPE,
  FRAME_MODULE_TYPE,
  parseFrameModuleAnswer,
  parseFrameModuleRequest,
} from "./index.js";

describe("the module door's messages (contract v11)", () => {
  it("a request names one kit layer, with an id", () => {
    expect(
      parseFrameModuleRequest({
        type: FRAME_MODULE_GET_TYPE,
        id: "1",
        name: "kit:fences",
      })
    ).toEqual({
      type: FRAME_MODULE_GET_TYPE,
      id: "1",
      name: "kit:fences",
    });
  });

  it("anything but a kit layer's name is dropped (React, the tokens, a path, a URL)", () => {
    for (const name of [
      "react",
      "tokensCss",
      "kit",
      "kit:",
      "kit:../x",
      "kit:Fences",
      "https://x.example/m.js",
      "",
    ]) {
      expect(
        parseFrameModuleRequest({ type: FRAME_MODULE_GET_TYPE, id: "1", name }),
        name
      ).toBeNull();
    }
    expect(
      parseFrameModuleRequest({
        type: FRAME_MODULE_GET_TYPE,
        id: "",
        name: "kit:fences",
      })
    ).toBeNull();
    expect(
      parseFrameModuleRequest({
        type: FRAME_MODULE_GET_TYPE,
        id: "x".repeat(65),
        name: "kit:fences",
      })
    ).toBeNull();
    expect(
      parseFrameModuleRequest({
        type: "synap:query",
        id: "1",
        name: "kit:fences",
      })
    ).toBeNull();
    expect(parseFrameModuleRequest(null)).toBeNull();
  });

  it("an answer carries the text or why there is none", () => {
    expect(
      parseFrameModuleAnswer({
        type: FRAME_MODULE_TYPE,
        id: "1",
        source: "export {}",
      })
    ).toEqual({
      type: FRAME_MODULE_TYPE,
      id: "1",
      source: "export {}",
    });
    expect(
      parseFrameModuleAnswer({ type: FRAME_MODULE_TYPE, id: "1", error: "no" })
    ).toEqual({
      type: FRAME_MODULE_TYPE,
      id: "1",
      error: "no",
    });
    expect(
      parseFrameModuleAnswer({ type: FRAME_MODULE_TYPE, id: "1" })
    ).toBeNull();
  });
});
