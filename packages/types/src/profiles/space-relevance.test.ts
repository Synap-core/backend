/**
 * THE rule for how a kind matters to a space, as a table: each row changes ONE
 * fact, so a leg dropped or moved to the wrong class fails its own row.
 */
import { describe, expect, it } from "vitest";
import {
  kindRelevanceIn,
  type KindDecl,
  type SpaceKindFacts,
} from "./space-relevance.js";

const HERE = "space-here";
const none: ReadonlySet<string> = new Set();
const facts = (over: Partial<SpaceKindFacts> = {}): SpaceKindFacts => ({
  workspaceId: HERE,
  grantedKindIds: none,
  overlaidKindIds: none,
  producedKinds: none,
  playbookKinds: none,
  recordKinds: none,
  viewKindIds: none,
  hiddenKinds: none,
  toldKinds: "all",
  ...over,
});
const kind = (over: Partial<KindDecl> = {}): KindDecl => ({
  id: "k1",
  slug: "gig",
  workspaceId: null,
  profileKind: "kind",
  ...over,
});
const K = new Set(["k1"]);
const SLUG = new Set(["gig"]);

describe("kindRelevanceIn", () => {
  it.each<[string, KindDecl, SpaceKindFacts, string | null]>([
    ["homed here", kind({ workspaceId: HERE }), facts(), "own"],
    ["granted to it", kind(), facts({ grantedKindIds: K }), "own"],
    ["overlaid by it", kind(), facts({ overlaidKindIds: K }), "own"],
    ["in intent.produces", kind(), facts({ producedKinds: SLUG }), "own"],
    ["worked by its playbook", kind(), facts({ playbookKinds: SLUG }), "own"],
    ["records here", kind(), facts({ recordKinds: K }), "used"],
    [
      "records here with no kind id, by slug",
      kind(),
      facts({ recordKinds: SLUG }),
      "used",
    ],
    ["a view scoped to it", kind(), facts({ viewKindIds: K }), "used"],
    ["pod-wide, untouched", kind(), facts(), "other"],
    ["homed elsewhere", kind({ workspaceId: "space-b" }), facts(), "other"],
    [
      "own wins over used",
      kind({ workspaceId: HERE }),
      facts({ recordKinds: K }),
      "own",
    ],
    ["a row with no id or home", { slug: "gig" }, facts(), "other"],
    [
      "hidden by an extension that is off, though homed and used here",
      kind({ workspaceId: HERE }),
      facts({ hiddenKinds: SLUG, recordKinds: K }),
      "other",
    ],
    [
      "another kind is hidden",
      kind({ workspaceId: HERE }),
      facts({ hiddenKinds: new Set(["grant"]) }),
      "own",
    ],
    [
      "a hidden role is told, not unknown",
      kind({ profileKind: "role" }),
      facts({ hiddenKinds: SLUG }),
      "other",
    ],
    // Cannot tell is never "other".
    ["withheld, nothing seen", kind(), facts({ toldKinds: none }), null],
    ["told for this kind", kind(), facts({ toldKinds: SLUG }), "other"],
    [
      "withheld, but records seen",
      kind(),
      facts({ toldKinds: none, recordKinds: K }),
      "used",
    ],
    [
      "withheld, but homed here",
      kind({ workspaceId: HERE }),
      facts({ toldKinds: none }),
      "own",
    ],
    ["a role, nothing seen", kind({ profileKind: "role" }), facts(), null],
    [
      "a role homed here",
      kind({ profileKind: "role", workspaceId: HERE }),
      facts(),
      "own",
    ],
  ])("%s", (_name, k, f, expected) => {
    expect(kindRelevanceIn(k, f)).toBe(expected);
  });
});
