/**
 * Backups › Add a destination (ui-design 59dd5907 variant A rev. 2, W2b).
 *
 * The control budget (rules/surfaces "One focus per screen": at most 15, one
 * filled button) is COUNTED on the rendered markup of each state: buttons,
 * links, radios and text fields.
 *
 * Rows, each ruling out a wrong outcome:
 *  - where: the two places that work end to end are the choices; a computer
 *    and another disk are one quiet line, never a dead choice; the vault is a
 *    line above the question with its door, never a choice (finding 813e3a59);
 *  - details: the NAME first; provider 9 controls, server 7; Back and Cancel;
 *  - test passed with the can-delete warning; passed without (no warning);
 *    failed with the place's own words; each 3 controls, one filled;
 *  - first copy: no Back (it exists), "Open <name>" the one filled button;
 *  - every heading from step 2 names the destination.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => "/backups/destinations/new",
}));

import {
  AddFlowView,
  type FlowHandlers,
  type FlowState,
} from "./add-flow-view";
import {
  EMPTY_DRAFT,
  canTest,
  chooseKind,
  chooseProvider,
  copyStateOf,
  inputOf,
  type Draft,
  type TestAnswer,
} from "./add-flow-model";

const noop = () => undefined;
const handlers: FlowHandlers = {
  onKind: noop,
  onContinue: noop,
  onBack: noop,
  onDraft: noop,
  onProvider: noop,
  onTest: noop,
  onCopy: noop,
};

const R2: Draft = {
  ...EMPTY_DRAFT,
  kind: "s3",
  name: "Cloudflare R2",
  provider: "r2",
  endpoint: "https://acc.r2.cloudflarestorage.com",
  bucket: "pod-backups",
  accessKeyId: "AK1",
  secretAccessKey: "SK1",
};

const render = (state: FlowState, draft: Draft = R2) =>
  renderToStaticMarkup(
    <AddFlowView
      state={state}
      draft={draft}
      canTest={canTest(draft)}
      handlers={handlers}
    />
  );

/** Buttons, links, radios and text fields in the markup. */
function controls(html: string) {
  const count = (re: RegExp) => (html.match(re) ?? []).length;
  return {
    total:
      count(/<button\b/g) +
      count(/<a\b/g) +
      count(/type="radio"/g) +
      count(/<input\b[^>]*data-slot="input"/g),
    filled: count(/<(?:button|a)\b[^>]*\bbg-primary\b/g),
  };
}

const answer = (over: Partial<TestAnswer> = {}): TestAnswer => ({
  passed: true,
  canDelete: true,
  steps: [
    { step: "reach", ok: true, detail: null },
    { step: "write", ok: true, detail: null },
    { step: "read", ok: true, detail: null },
    { step: "delete", ok: true, detail: null },
  ],
  ...over,
});

describe("Add a destination: where", () => {
  it("two choices that work, the later ones a quiet line, the vault a line above: 5 controls, one filled", () => {
    const html = render({ step: "where", vault: true }, EMPTY_DRAFT);
    expect(controls(html)).toEqual({ total: 5, filled: 1 });
    expect(html).toContain("A storage provider");
    expect(html).toContain("Your own backup server");
    expect(html).toContain("comes later");
    expect(html.match(/type="radio"/g)?.length).toBe(2);
    expect(html.indexOf("Synap’s vault already keeps a copy")).toBeLessThan(
      html.indexOf("A storage provider")
    );
  });

  it("no vault on this pod: no vault line, 4 controls", () => {
    const html = render({ step: "where", vault: false }, EMPTY_DRAFT);
    expect(html).not.toContain("Synap’s vault");
    expect(controls(html).total).toBe(4);
  });
});

describe("Add a destination: details", () => {
  it("a provider: the name first, then how to reach it; 9 controls, one filled; the heading names it", () => {
    const html = render({ step: "details" });
    expect(controls(html)).toEqual({ total: 9, filled: 1 });
    expect(html).toContain("Add Cloudflare R2");
    expect(html.indexOf("Name")).toBeLessThan(html.indexOf("Provider"));
    expect(html).toContain("Back");
    expect(html).toContain("Cancel");
  });

  it("your own server: 7 controls, one filled", () => {
    const server: Draft = {
      ...EMPTY_DRAFT,
      kind: "rest",
      name: "NAS",
      url: "https://nas.example:8000/pod",
      username: "me",
      password: "pw",
    };
    const html = render({ step: "details" }, server);
    expect(controls(html)).toEqual({ total: 7, filled: 1 });
    expect(html).toContain("Add NAS");
  });
});

describe("Add a destination: test", () => {
  const test = (a: TestAnswer) =>
    render({
      step: "test",
      test: { kind: "done", answer: a },
      adding: false,
      addFailed: false,
    });

  it("passed, the key can delete: the warning, Make the first copy; 3 controls", () => {
    const html = test(answer());
    expect(controls(html)).toEqual({ total: 3, filled: 1 });
    expect(html).toContain("Cloudflare R2 works");
    expect(html).toContain("This key can delete copies");
    expect(html).toContain("Make the first copy");
  });

  it("passed, the key cannot delete: no warning", () => {
    const html = test(
      answer({
        canDelete: false,
        steps: [
          { step: "reach", ok: true, detail: null },
          { step: "write", ok: true, detail: null },
          { step: "read", ok: true, detail: null },
          { step: "delete", ok: false, detail: "AccessDenied" },
        ],
      })
    );
    expect(html).not.toContain("This key can delete copies");
    expect(html).not.toContain("AccessDenied");
  });

  it("failed: the place's own words, nothing saved, Test again; 3 controls", () => {
    const html = test(
      answer({
        passed: false,
        canDelete: false,
        steps: [
          { step: "reach", ok: true, detail: null },
          { step: "write", ok: false, detail: "AccessDenied: Access Denied" },
        ],
      })
    );
    expect(controls(html)).toEqual({ total: 3, filled: 1 });
    expect(html).toContain("Cloudflare R2 did not pass the test");
    expect(html).toContain("“AccessDenied: Access Denied”");
    expect(html).toContain("Nothing was saved");
    expect(html).toContain("Test again");
    expect(html).not.toContain("Make the first copy");
  });
});

describe("Add a destination: first copy", () => {
  it("no Back: Open <name> is the one filled button, with Back to Backups; it says the copy runs", () => {
    const html = render({
      step: "copy",
      copy: "running",
      detail: null,
      requestFailed: false,
    });
    expect(controls(html)).toEqual({ total: 2, filled: 1 });
    expect(html).toContain("Cloudflare R2 is added");
    expect(html).toContain("Open Cloudflare R2");
    expect(html).toContain("Back to Backups");
    expect(html).not.toMatch(/>Back</);
    expect(html).toContain("The first copy is running");
  });

  it("a failed first copy says why", () => {
    const html = render({
      step: "copy",
      copy: "failed",
      detail: "restic backup failed",
      requestFailed: false,
    });
    expect(html).toContain("The first copy failed: restic backup failed");
  });
});

describe("the flow's model", () => {
  it("the provider suggests the name; a typed name is kept", () => {
    const d = chooseKind(EMPTY_DRAFT, "s3", "My backup server");
    expect(d.name).toBe("Cloudflare R2");
    expect(chooseProvider(d, "b2").name).toBe("Backblaze B2");
    expect(chooseProvider({ ...d, name: "Office R2" }, "b2").name).toBe(
      "Office R2"
    );
    expect(chooseKind(EMPTY_DRAFT, "rest", "My backup server").name).toBe(
      "My backup server"
    );
    expect(
      chooseKind({ ...EMPTY_DRAFT, name: "Office" }, "s3", "My backup server")
        .name
    ).toBe("Office");
  });

  it("the test waits for every field; the endpoint's placeholder is not an endpoint", () => {
    expect(canTest(R2)).toBe(true);
    expect(
      canTest({
        ...R2,
        endpoint: "https://<account id>.r2.cloudflarestorage.com",
      })
    ).toBe(false);
    expect(canTest({ ...R2, name: " " })).toBe(false);
    expect(inputOf(R2)).toEqual({
      kind: "s3",
      endpoint: "https://acc.r2.cloudflarestorage.com",
      bucket: "pod-backups",
      prefix: "pod",
      region: null,
      accessKeyId: "AK1",
      secretAccessKey: "SK1",
    });
  });

  it("the first copy: running until a result newer than the ask, then done or failed; an unreadable result is said", () => {
    const at = "2026-12-10T10:00:00Z";
    expect(copyStateOf({}, "d-00000001", at)).toBe("running");
    expect(
      copyStateOf(
        {
          "d-00000001": {
            at: "2026-12-10T09:00:00Z",
            status: "ok",
            snapshot: "a",
            detail: null,
          },
        },
        "d-00000001",
        at
      )
    ).toBe("running");
    expect(
      copyStateOf(
        {
          "d-00000001": {
            at: "2026-12-10T10:01:00Z",
            status: "failed",
            snapshot: null,
            detail: "x",
          },
        },
        "d-00000001",
        at
      )
    ).toBe("failed");
    expect(copyStateOf(null, "d-00000001", at)).toBe("unknown");
  });
});
