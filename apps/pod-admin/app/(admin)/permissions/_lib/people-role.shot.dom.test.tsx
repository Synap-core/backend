// @vitest-environment jsdom
/**
 * Permissions › a role in a space (Editor), drawn for the screenshot harness
 * (the readme in `app/_lib/__shots__`): the real page body, five states,
 * fixture names only. Without `SHOTS_OUT` this still proves each state draws
 * what it says and writes no file.
 */
import { describe, it, vi } from "vitest";

const h = vi.hoisted(() => ({ where: "" }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/permissions/roles/space-editor",
  useSearchParams: () => new URLSearchParams(h.where),
}));
vi.mock("../../../../lib/trpc", async () => {
  const mock = await import("../../../_lib/__shots__/mock-trpc");
  return { trpc: mock.trpc };
});

import { reads } from "../../../_lib/__shots__/mock-trpc";
import { renderShot } from "../../../_lib/__shots__/shot-harness";
import { en } from "./copy";
import { PeopleRolePage } from "./people-role";

const CLIENTS = "aaaaaaaa-0000-4000-8000-000000000001";
const RESEARCH = "aaaaaaaa-0000-4000-8000-000000000002";
const DAY = new Date("2026-12-26T15:00:00Z");
type Said = {
  answer: string;
  lockedBy: "owner" | "admin" | null;
  changedAt: Date;
  changedBy: string | null;
};
const said = (answer: string, lockedBy: Said["lockedBy"] = null): Said => ({
  answer,
  lockedBy,
  changedAt: DAY,
  changedBy: "Camille",
});

/** What `placeAnswers.forRole` answers: the pod's answer, and Clients' own. */
function forRole(opts: { pod?: Said; own?: Said; manager?: boolean }) {
  const manager = opts.manager ?? true;
  const spaces = manager
    ? [
        { id: CLIENTS, name: "Clients", mayChange: true, mayLock: true },
        { id: RESEARCH, name: "Research", mayChange: true, mayLock: true },
      ]
    : [];
  return reads().ok("placeAnswers.forRole", {
    pod: { mayChange: manager, mayLock: manager, isOwner: manager },
    spaces,
    acts: [
      {
        act: "record.delete" as const,
        question: "space:editor/record.delete",
        answers: ["never", "asks_first", "goes_ahead"],
        default: "asks_first",
        pod: opts.pod ?? null,
        spaces: spaces.map((s) => ({
          id: s.id,
          own: s.id === CLIENTS ? (opts.own ?? null) : null,
        })),
      },
    ],
  });
}

const states = [
  {
    state: "default",
    where: "",
    reads: () => forRole({}),
    shows: ["Editor, in a space", en["people.default"], "Asks first"],
  },
  {
    state: "changed",
    where: "",
    reads: () => forRole({ pod: said("goes_ahead") }),
    shows: ["Changed by Camille", en["people.backToDefault"]],
  },
  {
    state: "one-space",
    where: `where=${CLIENTS}`,
    reads: () => forRole({ pod: said("goes_ahead"), own: said("never") }),
    shows: ["Clients", en["people.ownAnswer"], en["people.backToEvery"]],
  },
  {
    state: "locked",
    where: "",
    reads: () => forRole({ pod: said("asks_first", "owner") }),
    shows: [en["people.locked"]],
  },
  {
    state: "read-only",
    where: "",
    reads: () => forRole({ pod: said("goes_ahead"), manager: false }),
    shows: ["Goes ahead", "Changed by Camille"],
  },
] as const;

describe("Permissions › a role in a space shots", () => {
  for (const s of states) {
    it(`draws ${s.state} at 1440`, async () => {
      h.where = s.where;
      await renderShot({
        screen: "role-in-a-space",
        state: s.state,
        width: 1440,
        height: 560,
        reads: s.reads(),
        element: <PeopleRolePage role="space:editor" />,
        shows: s.shows,
      });
    });
  }
});
