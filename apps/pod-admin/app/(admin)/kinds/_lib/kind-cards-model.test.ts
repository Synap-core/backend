import { describe, expect, it } from "vitest";
import { catalogProblems } from "@synap-core/types/i18n";
import { resolveStatusLabel } from "@synap-core/types/vocabulary";
import { en, fr } from "./copy";
import { kindRows, schemaFindings, type ProfileLike } from "./kinds-model";
import {
  filterKindCards,
  kindCards,
  kindFields,
  kindHref,
  kindLinkRows,
  kindScopeValues,
  lifecycleReadState,
  lifecycleStepLabel,
  linkedKinds,
  slugFromParam,
  type KindOverviewLike,
} from "./kind-cards-model";

const PROFILES: ProfileLike[] = [
  {
    id: "p-person",
    slug: "person",
    displayName: "Person",
    scope: "system",
    workspaceId: null,
  },
  {
    id: "p-deal",
    slug: "deal",
    displayName: "Deal",
    scope: "workspace",
    workspaceId: "w1",
  },
  {
    id: "p-task",
    slug: "task",
    displayName: "Task",
    scope: "system",
    workspaceId: null,
  },
];

// The wire shape of `profiles.adminKindsOverview`
// (services/profiles/admin-kinds-overview.ts).
const OVERVIEW: KindOverviewLike[] = [
  {
    profileId: "p-person",
    slug: "person",
    lifecycle: [
      { key: "new", label: null, category: "open" },
      { key: "active", label: "Working with", category: "active" },
    ],
    links: [
      {
        relationSlug: "works_at",
        relationName: "Works At",
        direction: "out",
        otherProfileId: "p-company",
        otherSlug: "company",
        otherName: "Company",
      },
      {
        relationSlug: "owner",
        relationName: "Owner",
        direction: "in",
        otherProfileId: "p-deal",
        otherSlug: "deal",
        otherName: "Deal",
      },
      {
        relationSlug: "manages",
        relationName: "Manages",
        direction: "in",
        otherProfileId: "p-deal",
        otherSlug: "deal",
        otherName: "Deal",
      },
    ],
    spaceIds: ["w1", "w2"],
    processes: [{ id: "pb1", name: "Qualify a lead", status: "active" }],
    madeBy: [],
  },
  {
    profileId: "p-task",
    slug: "task",
    lifecycle: null,
    links: [
      {
        relationSlug: "blocks",
        relationName: "",
        direction: "out",
        otherProfileId: "p-task",
        otherSlug: "task",
        otherName: "Task",
      },
    ],
    spaceIds: [],
    processes: [],
    madeBy: [],
  },
];

const rows = kindRows(
  PROFILES,
  [{ profileSlug: "person", count: 3 }],
  schemaFindings([]),
  new Map([["w1", "Sales"]])
);

describe("kind cards", () => {
  it("join each kind row to its overview by profile id; a kind the overview lacks reads null", () => {
    const cards = kindCards(rows, OVERVIEW);
    const of = (id: string) => cards.find((c) => c.row.id === id)!;
    expect(of("p-person").overview?.spaceIds).toEqual(["w1", "w2"]);
    expect(of("p-task").overview?.lifecycle).toBeNull();
    expect(of("p-deal").overview).toBeNull();
    // A failed or loading overview: every card still drawn, none invented.
    expect(kindCards(rows, null).every((c) => c.overview === null)).toBe(true);
  });

  it("name each other kind once, never the kind itself", () => {
    expect(linkedKinds(OVERVIEW[0]!)).toEqual([
      { slug: "company", name: "Company" },
      { slug: "deal", name: "Deal" },
    ]);
    expect(linkedKinds(OVERVIEW[1]!)).toEqual([]);
  });

  it("say a declared step's authored label, else the vocabulary's", () => {
    expect(lifecycleStepLabel({ key: "active", label: "Working with" })).toBe(
      "Working with"
    );
    expect(lifecycleStepLabel({ key: "new", label: null })).toBe(
      resolveStatusLabel("new")
    );
  });

  it("filter by search and by the scopes the kinds hold", () => {
    const cards = kindCards(rows, OVERVIEW);
    expect(kindScopeValues(cards)).toEqual([
      { scope: "Sales", count: 1 },
      { scope: "System", count: 2 },
    ]);
    const ids = (q: string, scope: string | null) =>
      filterKindCards(cards, { query: q, scope }).map((c) => c.row.id);
    expect(ids("", "Sales")).toEqual(["p-deal"]);
    expect(ids("TAS", null)).toEqual(["p-task"]);
    expect(ids("per", "Sales")).toEqual([]);
  });

  it("open the kind's own page by its slug", () => {
    expect(kindHref("crm lead")).toBe("/kinds/crm%20lead");
    expect(slugFromParam("crm%20lead")).toBe("crm lead");
    expect(slugFromParam("100%")).toBe("100%");
  });
});

describe("a kind's page", () => {
  it("lists its fields in display order, named by the field-label door", () => {
    expect(
      kindFields([
        {
          slug: "status",
          valueType: "enum",
          displayOrder: 2,
          isLifecycle: true,
        },
        {
          slug: "email",
          valueType: "string",
          displayOrder: 1,
          required: true,
          uiHints: { label: "E-mail" },
        },
        { slug: null, valueType: "string" },
      ])
    ).toEqual([
      {
        slug: "email",
        label: "E-mail",
        type: "String",
        required: true,
        isLifecycle: false,
      },
      {
        slug: "status",
        label: "Status",
        type: "Enum",
        required: false,
        isLifecycle: true,
      },
    ]);
  });

  it("reads an undeclared lifecycle as a fact, any other error as a failure", () => {
    const state = (isError: boolean, errorCode?: string) =>
      lifecycleReadState({ isLoading: false, isError, errorCode });
    expect(state(true, "PRECONDITION_FAILED")).toBe("none");
    expect(state(true, "INTERNAL_SERVER_ERROR")).toBe("failed");
    expect(state(true, undefined)).toBe("failed");
    expect(state(false)).toBe("declared");
    expect(
      lifecycleReadState({
        isLoading: true,
        isError: false,
        errorCode: undefined,
      })
    ).toBe("loading");
  });

  it("draws each link with its relation's name and a door to the other kind", () => {
    expect(
      kindLinkRows(OVERVIEW[0]!).map((l) => [
        l.relation,
        l.direction,
        l.other.href,
      ])
    ).toEqual([
      ["Works at", "out", "/kinds/company"],
      ["Owner", "in", "/kinds/deal"],
      ["Manages", "in", "/kinds/deal"],
    ]);
    // Two relations the same way to one kind (Owner, Manages to Deal) each
    // name themselves; a lone relation keeps the direction's plain label.
    expect(kindLinkRows(OVERVIEW[0]!).map((l) => l.shared)).toEqual([
      false,
      true,
      true,
    ]);
    // The very same link read twice is one row.
    const twice = {
      links: [OVERVIEW[1]!.links[0]!, OVERVIEW[1]!.links[0]!],
    };
    expect(kindLinkRows(twice)).toHaveLength(1);
    // A relation with no name says its slug, humanized; none when unread.
    expect(kindLinkRows(OVERVIEW[1]!)[0]!.relation).toBe("Blocks");
    expect(kindLinkRows(null)).toEqual([]);
  });
});

describe("the kinds pages' words", () => {
  it("translates every English key, with the same arguments", () => {
    expect(catalogProblems({ en, fr })).toEqual([]);
  });
});
