// @vitest-environment jsdom
/**
 * Make release says what the pod did (finding M7): the toast tells a release
 * made from one that already was (`newRelease: false`), and a conflict (the
 * version is already a release under another label) shows the pod's own
 * sentence with no confirm to retry, a Close and a way to read that release.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createT } from "@synap-core/types/i18n";

const h = vi.hoisted(() => ({
  toast: vi.fn(),
  result: null as unknown,
  error: null as unknown,
}));

vi.mock("@heroui/react", async (orig) => ({
  ...(await orig<typeof import("@heroui/react")>()),
  addToast: h.toast,
}));
vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      documents: {
        versions: { list: { invalidate: () => undefined } },
        getAt: { invalidate: () => undefined },
      },
    }),
    documents: {
      versions: {
        promote: {
          useMutation: () => ({
            mutate: (_: unknown, o: { onSuccess: (r: unknown) => void }) =>
              o.onSuccess(h.result),
            reset: () => undefined,
            isPending: false,
            error: h.error,
          }),
        },
      },
    },
  },
}));

import { TIME_CATALOGS, en, fr } from "./copy";
import { MakeRelease, releaseFailure } from "./make-release";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const t = createT("en", TIME_CATALOGS);
let root: Root | null = null;
beforeEach(() => {
  h.toast.mockReset();
  h.result = null;
  h.error = null;
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

function draw(onRead = vi.fn()) {
  act(() =>
    root!.render(
      <MakeRelease
        documentId="d-1"
        versionId="v-3"
        nextNumber={3}
        source={{ kind: "working", savedWhen: "now" }}
        name="the working copy"
        t={t}
        onRead={onRead}
      />
    )
  );
  act(() => {
    document
      .querySelector<HTMLButtonElement>("button[data-make-release]")!
      .click();
  });
  return onRead;
}
const confirm = () =>
  document.querySelector<HTMLButtonElement>("button[data-confirm]")!;

describe("the toast tells the truth", () => {
  it("a new release says made", () => {
    h.result = { releaseNumber: 3, versionId: "v-3", newRelease: true };
    draw();
    act(() => confirm().click());
    expect(h.toast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Release 3 made" })
    );
  });
  it("an existing release says already, never made", () => {
    h.result = { releaseNumber: 2, versionId: "v-3", newRelease: false };
    draw();
    act(() => confirm().click());
    expect(h.toast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Already release 2" })
    );
  });
});

describe("a conflict", () => {
  const message =
    'This version is already release 2 ("Pricing"): a release cannot be renamed.';
  it("shows the pod's sentence, cannot be retried, and reads the release", () => {
    h.error = { message, data: { code: "CONFLICT" } };
    const onRead = draw();
    const body = document.body.textContent ?? "";
    expect(body).toContain(message);
    expect(body).not.toContain(en["release.failed"]);
    expect(body).not.toContain(en["release.retry"]);
    expect(confirm().hasAttribute("disabled")).toBe(true);
    expect(body).toContain(en["release.close"]);
    act(() =>
      document
        .querySelector<HTMLButtonElement>("button[data-release-read]")!
        .click()
    );
    expect(onRead).toHaveBeenCalledWith("v-3");
  });
});

describe("a refused release", () => {
  it("says the pod's refusal under our words; any other failure says nothing was released", () => {
    const reason =
      "Only an owner or admin of this document's space can make a release.";
    expect(
      releaseFailure({ message: reason, data: { code: "FORBIDDEN" } }, t)
    ).toEqual({ headline: en["release.refused"], detail: reason });
    expect(fr["release.refused"]).not.toBe(en["release.refused"]);
    expect(
      releaseFailure(
        { message: "boom", data: { code: "INTERNAL_SERVER_ERROR" } },
        t
      )
    ).toEqual({ headline: en["release.failed"], detail: null });
    expect(releaseFailure(null, t)).toBeNull();
  });
});
