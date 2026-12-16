/**
 * What an import run made (decision 99b638b1), RENDERED (react-dom/server):
 * the records as marks by kind (capped, then "Show all N"), the projects and
 * views as doors to their own pages, and ONE filled button, "Create this
 * vault's home", that runs the pod's playbook through `playbooks.run` with
 * what the pod asked for, in the import's space; no button when the pod has
 * no invitation or the reader is not the run's owner. What the run door
 * answered is told with its door (`homeRunNotice`); the run read's `made` is
 * narrowed by `runMadeOf`. A French page has no English word of its own.
 */
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";

const SPACE = "6f1c2c1e-0000-4000-8000-0000000000cc";
const PLAYBOOK = "6f1c2c1e-0000-4000-8000-0000000000dd";
const PROJECT = "6f1c2c1e-0000-4000-8000-0000000000ee";
const VIEW = "6f1c2c1e-0000-4000-8000-0000000000ff";
const RUN = "6f1c2c1e-0000-4000-8000-000000000111";

const h = vi.hoisted(() => ({
  presses: new Map<string, () => void>(),
  runs: [] as unknown[],
  options: null as null | {
    onSuccess?: (answer: unknown) => void;
    onError?: (error: unknown) => void;
  },
  toasts: [] as Array<Record<string, unknown>>,
}));

vi.mock("@heroui/react", async (importOriginal) => {
  const real = await importOriginal<typeof import("@heroui/react")>();
  const Button = (props: Record<string, unknown>) => {
    const key =
      (props["data-made-home"] as string | undefined) ??
      (typeof props.children === "string" ? props.children : undefined);
    if (key && typeof props.onPress === "function") {
      h.presses.set(key, props.onPress as () => void);
    }
    return createElement(real.Button, props as never);
  };
  return {
    ...real,
    Button,
    addToast: (toast: Record<string, unknown>) => {
      h.toasts.push(toast);
      return "";
    },
  };
});
vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    playbooks: {
      run: {
        useMutation: (options: typeof h.options) => {
          h.options = options;
          return {
            mutate: (input: unknown) => h.runs.push(input),
            isPending: false,
          };
        },
      },
    },
  },
}));
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: unknown }) => (
    <a href={href}>{children as never}</a>
  ),
}));

import { ImportRunMadeSection } from "./import-run-made";
import {
  homeRunNotice,
  runMadeOf,
  runMadeShown,
  type RunMade,
} from "./import-run-model";

const made = (over: Partial<RunMade> = {}): RunMade => ({
  total: 31,
  byKind: [
    { kind: "note", n: 20 },
    { kind: "person", n: 5 },
    { kind: "company", n: 2 },
    { kind: "task", n: 2 },
    { kind: "event", n: 1 },
    { kind: "decision", n: 1 },
  ],
  projects: [{ id: PROJECT, name: "Alpha", reused: true }],
  views: [{ id: VIEW, name: "Notes", viewType: "table" }],
  workspaceId: SPACE,
  homeInvite: { playbookId: PLAYBOOK, params: { what: "WHAT-TO-MAKE" } },
  ...over,
});

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

const render = (m: RunMade, canMakeHome = true) =>
  renderToStaticMarkup(
    <ImportRunMadeSection made={m} canMakeHome={canMakeHome} />
  );

beforeEach(() => {
  h.presses.clear();
  h.runs.length = 0;
  h.toasts.length = 0;
  h.options = null;
});
afterEach(() => setAmbientCatalogLocale("en"));

describe("What it made", () => {
  it("counts the records by kind as marks, capped, then Show all", () => {
    const html = render(made());
    expect(text(html)).toContain("What it made");
    expect(text(html)).toContain("31 records");
    expect(text(html)).toContain("20 Notes");
    expect(text(html)).toContain("1 Event");
    // Five marks, then "Show all 6".
    expect(html.split("data-made-kind=").length - 1).toBe(5);
    expect(h.presses.has("Show all 6")).toBe(true);
  });

  it("draws the projects and views as doors to their own pages", () => {
    const html = render(made());
    expect(html).toMatch(new RegExp(`href="[^"]*${PROJECT}"[^>]*>Alpha<`));
    expect(html).toMatch(new RegExp(`href="[^"]*${VIEW}"[^>]*>Notes<`));
    expect(text(html)).toContain("Already in your pod");
  });

  it("ONE filled button runs the home's playbook in the import's space", () => {
    const html = render(made());
    expect(html.split('data-made-home="invite"').length - 1).toBe(1);
    expect(text(html)).toContain("Create this vault’s home");
    h.presses.get("invite")!();
    expect(h.runs).toEqual([
      {
        playbookId: PLAYBOOK,
        params: { what: "WHAT-TO-MAKE" },
        workspaceId: SPACE,
      },
    ]);
  });

  it("tells what the run door answered, with its door", () => {
    render(made());
    h.options!.onSuccess!({ status: "running", session: { id: RUN } });
    expect(h.toasts[0]?.title).toBe("Its home is being made");
    expect(h.toasts[0]?.color).toBe("success");
    expect(h.toasts[0]?.endContent).toBeTruthy();
    h.options!.onError!({ message: "boom", data: { code: "INTERNAL" } });
    expect(h.toasts[1]?.title).toBe(
      "Making its home wasn’t started. Try again."
    );
    expect(h.toasts[1]?.color).toBe("danger");
  });

  it("no button when the pod has no invitation, or the reader is not the owner", () => {
    expect(render(made({ homeInvite: null }))).not.toContain("data-made-home");
    expect(render(made(), false)).not.toContain("data-made-home");
  });

  it("a French page speaks French", () => {
    setAmbientCatalogLocale("fr");
    const t = text(render(made()));
    expect(t).toContain("Ce qu’il a créé");
    expect(t).toContain("Créer l’accueil de ce coffre");
    expect(t).not.toContain("What it made");
  });
});

describe("the run read's made, narrowed", () => {
  it("reads the door's made, and drops a malformed row", () => {
    const read = {
      status: "import",
      made: {
        total: 3,
        byKind: [{ kind: "note", n: 3 }, { kind: "", n: 1 }, "x"],
        projects: [{ id: PROJECT, name: "Alpha", reused: false }, { id: 1 }],
        views: [{ id: VIEW, name: "Notes", viewType: "list" }],
        workspaceId: SPACE,
        homeInvite: { playbookId: PLAYBOOK, params: { what: "W" } },
      },
    };
    expect(runMadeOf(read)).toEqual({
      total: 3,
      byKind: [{ kind: "note", n: 3 }],
      projects: [{ id: PROJECT, name: "Alpha", reused: false }],
      views: [{ id: VIEW, name: "Notes", viewType: "list" }],
      workspaceId: SPACE,
      homeInvite: { playbookId: PLAYBOOK, params: { what: "W" } },
    });
  });

  it("null before anything is approved; an empty made is not shown", () => {
    expect(runMadeOf({ status: "import", made: null })).toBeNull();
    expect(runMadeOf({ status: "import" })).toBeNull();
    expect(
      runMadeShown(made({ total: 0, byKind: [], projects: [], views: [] }))
    ).toBe(false);
    expect(runMadeShown(made())).toBe(true);
  });
});

describe("homeRunNotice", () => {
  it("a started run, a request, a draft: each with its door, the button steps back", () => {
    expect(homeRunNotice({ kind: "opened", href: "/r" })).toMatchObject({
      key: "made.home.opened",
      href: "/r",
      started: true,
    });
    expect(homeRunNotice({ kind: "proposed", href: "/p" })).toMatchObject({
      key: "made.home.proposed",
      href: "/p",
      started: true,
    });
    expect(homeRunNotice({ kind: "draft", href: null })).toMatchObject({
      key: "made.home.draft",
      started: true,
    });
  });

  it("nothing started: why, and the button stays", () => {
    expect(
      homeRunNotice({ kind: "blocked", skills: ["Web"], detail: "x" })
    ).toMatchObject({
      key: "made.home.blocked",
      skills: ["Web"],
      detail: null,
      started: false,
    });
    expect(
      homeRunNotice({ kind: "notStarted", detail: "skipped" })
    ).toMatchObject({ key: "made.home.notStarted", detail: "skipped" });
    expect(homeRunNotice({ kind: "failed", detail: null })).toMatchObject({
      key: "made.home.failed",
      color: "danger",
      started: false,
    });
  });
});
