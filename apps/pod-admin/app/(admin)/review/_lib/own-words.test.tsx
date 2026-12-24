/**
 * "Something else…": one quiet door; its field and Send appear only once it
 * is tapped, and Send hands the person's words, trimmed, to the host.
 * Rendered with react-dom/server (pod-admin's vitest runs in node): the open
 * state is forced through `useState`, and Button hands its press handler to
 * the test.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const { buttons, forced } = vi.hoisted(() => ({
  buttons: [] as Array<{
    children?: unknown;
    onPress?: () => void;
    isDisabled?: boolean;
  }>,
  /** When set: the field is open and holds these words. */
  forced: { words: null as string | null },
}));

vi.mock("react", async (importOriginal) => {
  const real = await importOriginal<typeof import("react")>();
  return {
    ...real,
    useState: ((init: unknown) =>
      forced.words === null
        ? real.useState(init)
        : init === false
          ? [true, () => {}]
          : init === ""
            ? [forced.words, () => {}]
            : real.useState(init)) as unknown as typeof real.useState,
  };
});

vi.mock("@heroui/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@heroui/react")>();
  const { createElement } = await import("react");
  return {
    ...actual,
    Button: (props: { children?: unknown; onPress?: () => void }) => {
      buttons.push(props);
      return createElement(
        "button",
        { type: "button" },
        props.children as never
      );
    },
  };
});

import { OwnWords } from "./own-words";
import { en } from "../../../_lib/request/copy";

afterEach(() => {
  buttons.length = 0;
  forced.words = null;
});

describe("OwnWords", () => {
  it("closed: one quiet door, no field", () => {
    const html = renderToStaticMarkup(
      <OwnWords busy={false} onSend={() => {}} />
    );
    expect(buttons.map((b) => b.children)).toEqual([en["ask.other"]]);
    expect(html).not.toContain("<textarea");
  });

  it("open: Send hands the person's words, trimmed, to the host", () => {
    forced.words = "  Yes, but only on staging ";
    const sent: string[] = [];
    const html = renderToStaticMarkup(
      <OwnWords busy={false} onSend={(w) => sent.push(w)} />
    );
    expect(html).toContain("<textarea");
    const send = buttons.find((b) => b.children === en["ask.send"]);
    expect(send?.isDisabled).toBe(false);
    send!.onPress!();
    expect(sent).toEqual(["Yes, but only on staging"]);
  });

  it("open with nothing written: Send waits", () => {
    forced.words = "   ";
    renderToStaticMarkup(<OwnWords busy={false} onSend={() => {}} />);
    const send = buttons.find((b) => b.children === en["ask.send"]);
    expect(send?.isDisabled).toBe(true);
  });
});
