// @vitest-environment jsdom
/**
 * A personality's page: its skills and rules as rows with their delivery, its
 * agents marked as on the Personalities list, and "Add" writing through
 * `personalities.upsert`. Stubbed: the tRPC client, the page frame, the form's
 * dialog and HeroUI's select (drawn open, as buttons).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, type ReactElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

const h = vi.hoisted(() => ({
  locale: "en",
  mine: true,
  nobody: false,
  calls: [] as Array<[string, unknown]>,
}));

vi.mock("@heroui/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@heroui/react")>()),
  SelectItem: () => null,
  Select: ({
    label,
    selectedKeys,
    onSelectionChange,
    children,
  }: {
    label: string;
    selectedKeys: Set<string>;
    onSelectionChange: (keys: Set<string>) => void;
    children: ReactElement<{ children: ReactNode }>[];
  }) => (
    <fieldset data-select={label}>
      {children.map((item) => (
        <button
          key={item.key}
          type="button"
          data-option={String(item.key)}
          onClick={() =>
            onSelectionChange(new Set([...selectedKeys, String(item.key)]))
          }
        >
          {item.props.children}
        </button>
      ))}
    </fieldset>
  ),
}));
vi.mock("next/navigation", () => ({
  useParams: () => ({ slug: "dev" }),
  useRouter: () => ({ replace() {}, push() {} }),
}));
vi.mock("../../../components/side-nav-role", () => ({
  useConsoleRole: () => "admin",
}));
vi.mock("../../../components/form-modal", () => ({
  FormModal: ({
    children,
    onSubmit,
  }: {
    children: ReactNode;
    onSubmit: () => void;
  }) => (
    <div>
      {children}
      <button type="button" data-submit onClick={onSubmit}>
        submit
      </button>
    </div>
  ),
}));
vi.mock("../../../../_lib/object/content/content-block", () => ({
  ContentBody: () => null,
}));
vi.mock("../../../../_lib/object/views/object-frame", () => ({
  consoleFrame: () => ({
    loading: () => null,
    failure: () => null,
    object: (props: { children: ReactNode; rail: ReactNode }) => (
      <main>
        {props.children}
        <aside>{props.rail}</aside>
      </main>
    ),
  }),
}));
vi.mock("../../../tools/_lib/use-all-skills", () => {
  const row = (id: string, name: string, extra: object = {}) => ({
    id,
    name,
    slug: id,
    kind: "instruction",
    approved: true,
    scope: "pod",
    workspaceId: null,
    metadata: {},
    ...extra,
  });
  const skills = [
    row("waves", "Ship in verified waves"),
    row("rules/no-main", "Never push to main", {
      category: "rule",
      metadata: { rule: { strength: "must" } },
    }),
    row("rules/small", "Keep changes small", { category: "rule" }),
  ];
  return {
    useAllSkills: () => ({
      skills,
      isLoading: false,
      isError: false,
      refetch: () => undefined,
    }),
  };
});
vi.mock("../../../../../lib/trpc", () => {
  const dev = () => ({
    id: "p1",
    slug: "dev",
    name: "Dev",
    icon: null,
    description: null,
    instructions: "Small steps.",
    skills: ["waves", "rules/no-main"],
    contextRefs: [],
    toolEmphasis: [],
    modelTier: null,
    scope: "pod",
    mine: h.mine,
    archived: false,
  });
  const answers: Record<string, () => unknown> = {
    "personalities.get": dev,
    "agentUsers.list": () => [
      { id: "a1", name: "Claude Code", createdByUserId: "me" },
    ],
    "users.me": () => ({ id: "me", locale: h.locale }),
    "personalities.usedBy": () => ({
      agents: h.nobody
        ? []
        : [
            {
              agentUserId: "a1",
              name: "Claude Code",
              isDefault: true,
              delivery: "turn",
            },
            {
              agentUserId: "a2",
              name: "Muse",
              isDefault: false,
              delivery: "turn",
            },
          ],
      playbookSteps: [],
    }),
    "workspaces.list": () => [],
    "knowhow.overview": () => ({
      items: [
        { id: "waves", delivery: "when-it-fits" },
        { id: "rules/no-main", delivery: "every-turn" },
      ],
    }),
  };
  const leaf = (path: string): unknown =>
    new Proxy(() => undefined, {
      get(_t, key: string) {
        if (key === "useQuery")
          return () => ({
            data: answers[path]?.(),
            error: null,
            isLoading: false,
            isError: false,
            refetch: async () => undefined,
          });
        if (key === "useMutation")
          return () => ({
            isPending: false,
            mutate: (input: unknown) => h.calls.push([path, input]),
          });
        if (key === "useQueries") return () => [];
        if (key === "useUtils") return () => leaf("utils");
        return leaf(path ? `${path}.${key}` : key);
      },
    });
  return { trpc: leaf("") };
});

import { ConsoleLocaleProvider } from "../../../../../lib/i18n/locale-provider";
import PersonalityPage from "./page";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement;
afterEach(() => {
  act(() => root?.unmount());
  host.remove();
  h.calls.length = 0;
  h.locale = "en";
  h.mine = true;
  h.nobody = false;
});

function mount() {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  act(() =>
    root!.render(
      <ConsoleLocaleProvider>
        <PersonalityPage />
      </ConsoleLocaleProvider>
    )
  );
}

const meterOf = (rowId: string) =>
  host
    .querySelector(`[data-row-id="${rowId}"] [data-delivery]`)
    ?.getAttribute("aria-label");
const holds = () =>
  [...host.querySelectorAll("[data-hold]")].map((el) => [
    el.getAttribute("data-hold"),
    el.textContent,
  ]);
const headings = () =>
  [...host.querySelectorAll("main h2, main h3")].map((el) =>
    // A section's count sits in the heading, after its words.
    el.textContent!.replace(/\d+$/, "")
  );
const press = async (selector: string) => {
  const el = host.querySelector<HTMLElement>(selector)!;
  await act(async () => el.click());
};

describe("a personality's page", () => {
  it.each([
    {
      locale: "en",
      fits: "When it fits",
      always: "Every turn",
      sections: ["Skills it loads", "Rules it brings", "Its words"],
      held: [
        ["default", "Default"],
        ["also", "Can also be"],
      ],
    },
    {
      locale: "fr",
      fits: "Quand c’est utile",
      always: "À chaque tour",
      sections: ["Compétences qu’elle charge", "Règles qu’elle apporte"],
      held: [
        ["default", "Par défaut"],
        ["also", "Peut aussi être"],
      ],
    },
  ])(
    "draws rows with their delivery, and its agents ($locale)",
    ({ locale, fits, always, sections, held }) => {
      h.locale = locale;
      mount();
      expect(meterOf("waves")).toBe(fits);
      expect(meterOf("rules/no-main")).toBe(always);
      expect(headings().slice(0, sections.length)).toEqual(sections);
      expect(holds()).toEqual(held);
    }
  );

  it("adds a rule with the personality upsert, its slug appended", async () => {
    mount();
    await press('button[aria-label="Add to “Rules it brings”"]');
    // Only that picker.
    expect(host.querySelectorAll("[data-select]")).toHaveLength(1);
    await press('[data-option="rules/small"]');
    await press("[data-submit]");
    expect(h.calls).toEqual([
      [
        "personalities.upsert",
        expect.objectContaining({
          slug: "dev",
          scope: "pod",
          instructions: "Small steps.",
          skills: ["waves", "rules/no-main", "rules/small"],
        }),
      ],
    ]);
  });

  it("keeps the agents section, with Add, when nobody wears it", () => {
    h.nobody = true;
    mount();
    expect(host.querySelector("aside")!.textContent).toContain("No agent yet");
    expect(
      host.querySelector('button[aria-label="Add an agent to Dev"]')
    ).not.toBeNull();
  });

  it("offers no Add to who cannot edit it", () => {
    h.mine = false;
    mount();
    expect(meterOf("waves")).toBe("When it fits");
    expect(host.querySelector('button[aria-label^="Add to"]')).toBeNull();
  });
});
