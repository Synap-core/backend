// @vitest-environment jsdom
/**
 * The places where a name stands alone, drawn for the screenshot harness (the
 * readme in `app/_lib/__shots__`): Home's "Needs you" rows, a goal's project
 * in a session, and a space beside a project of nearly the same name. Fixture
 * names only. Without `SHOTS_OUT` it proves each says what it is.
 */
import { describe, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("../../../lib/trpc", async () => {
  const mock = await import("../__shots__/mock-trpc");
  return { trpc: mock.trpc };
});

import { reads } from "../__shots__/mock-trpc";
import { renderShot } from "../__shots__/shot-harness";
import type { ReviewRow } from "../../(admin)/review/_lib/review-rows";
import { NeedsYouRow } from "../projects-home/projects-home";
import { IdentityMark } from "./identity-mark";

const SPACE = { id: "aaaaaaaa-0000-4000-8000-000000000001", colorSlot: 5 };
const PROJECT = { id: "bbbbbbbb-0000-4000-8000-000000000002", colorSlot: 5 };

const row = (over: Partial<ReviewRow>): ReviewRow =>
  ({
    key: String(over.title),
    nounKind: "proposal",
    who: "Claude",
    reason: null,
    count: 1,
    occurredAt: null,
    detail: null,
    objectHref: "/",
    ...over,
  }) as ReviewRow;

const Names = () => (
  <div className="mx-auto flex max-w-3xl flex-col gap-6 p-4">
    <section>
      <h2 className="mb-2 text-sm font-semibold">Needs you</h2>
      <ul className="divide-y divide-foreground/10 rounded-xl bg-content1 ring-1 ring-foreground/10">
        <NeedsYouRow
          row={row({
            title: "Create exercise “Plank”",
            where: "Sport & health",
            whereKind: "workspace",
          })}
        />
        <NeedsYouRow
          row={row({
            title: "Which days suit you?",
            nounKind: "ask",
            where: "Getting fit",
            whereKind: "project",
          })}
        />
        <NeedsYouRow
          row={row({
            title: "Is this check met?",
            nounKind: "track",
            where: "Train twice a week",
            whereKind: "track",
          })}
        />
      </ul>
    </section>
    <section>
      <h2 className="mb-2 text-sm font-semibold">A session’s goal</h2>
      <p className="type-meta">
        Train twice a week
        <span className="text-foreground/65"> · Getting fit</span>
      </p>
    </section>
    <section>
      <h2 className="mb-2 text-sm font-semibold">A space, a project</h2>
      {(["md", "xs"] as const).map((size) => (
        <div key={size} className="mb-3 flex flex-wrap items-center gap-6">
          {(
            [
              ["workspace", "Sport & health", { ...SPACE, icon: null }],
              ["project", "Getting fit", { ...PROJECT, icon: null }],
              ["workspace", "Music", { ...SPACE, icon: "🎵" }],
              ["project", "Album one", { ...PROJECT, icon: "🎵" }],
            ] as const
          ).map(([, name, look]) => (
            <span
              key={name}
              className="inline-flex items-center gap-2 text-[13px]"
            >
              <IdentityMark size={size} place={{ ...look, name }} />
              {name}
            </span>
          ))}
        </div>
      ))}
    </section>
  </div>
);

describe("names say what they are", () => {
  it.each([
    ["desktop", 1100],
    ["phone", 390],
  ])("%s", async (state, width) => {
    await renderShot({
      screen: "names-before",
      state,
      width,
      height: 640,
      reads: reads(),
      element: <Names />,
      shows: [
        "Sport & health",
        "Getting fit",
        "Train twice a week",
      ],
    });
  });
});
