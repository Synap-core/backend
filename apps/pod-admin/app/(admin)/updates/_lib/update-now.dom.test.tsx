// @vitest-environment jsdom
/**
 * Update now asks once before it restarts the pod, and every refusal says who
 * can help (the pod sends no name, so a linked pod points at its adviser and
 * any other at whoever runs the server).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createT } from "@synap-core/types/i18n";
import { en, fr } from "./copy";
import { UpdateNowButton, updateNowLine } from "./update-now";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const t = createT("en", { en, fr });

let root: Root | null = null;
beforeEach(() => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const button = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent === label
  );

describe("Update now", () => {
  it("sends nothing on the first press; only the confirm sends it", () => {
    const onConfirm = vi.fn();
    act(() =>
      root!.render(
        <UpdateNowButton
          t={t}
          blocked={false}
          sending={false}
          onConfirm={onConfirm}
          channel="Stable"
        />
      )
    );
    act(() => button("Update now")!.click());
    expect(onConfirm).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("restarts");
    expect(document.body.textContent).toContain("Stable");
    act(() => button("Cancel")!.click());
    expect(onConfirm).not.toHaveBeenCalled();

    act(() => button("Update now")!.click());
    const confirm = document.querySelector<HTMLButtonElement>(
      "button[data-confirm]"
    )!;
    act(() => confirm.click());
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });
});

describe("a refusal says who can help", () => {
  const pinned = {
    kind: "refused" as const,
    at: null,
    reason: "pinned" as const,
  };

  it("a pod with a Control Plane link points at the adviser", () => {
    const line = updateNowLine(t, pinned, true)!;
    expect(line).toContain("pinned");
    expect(line).toContain("Your adviser");
  });

  it("any other pod points at whoever runs the server", () => {
    expect(updateNowLine(t, pinned, false)).toContain(
      "Whoever runs this server"
    );
  });

  it("every refusal reason carries the help sentence, in French too", () => {
    const tFr = createT("fr", { en, fr });
    for (const reason of [
      "pinned",
      "waiting",
      "channel",
      "policy",
      "other",
    ] as const) {
      const s = { kind: "refused" as const, at: null, reason };
      expect(updateNowLine(t, s, true)).toContain("Your adviser");
      expect(updateNowLine(tFr, s, false)).toContain("La personne qui gère");
    }
  });
});
