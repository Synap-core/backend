/** The one naming rule: which row is the template's, and may it be renamed. */
import { describe, expect, it } from "vitest";
import {
  decideTemplateName,
  FORMER_NAMES_MAX,
  pickTemplateItemRow,
  readFormerNames,
  sureFormerNames,
  sureKeys,
  TEMPLATE_ITEMS_MAX,
  TEMPLATE_NAME_MAX,
  unreadFormerNames,
} from "./template-item-name.js";

const decide = (live: string, stamp?: string) =>
  decideTemplateName({
    live,
    declared: "Clients",
    formerNames: ["CRM", "Sales"],
    stamp,
  });

describe("readFormerNames", () => {
  it("reads a few short texts, whatever a template sends", () => {
    const trap = { toString: 1, valueOf: 1 };
    const long = "x".repeat(TEMPLATE_NAME_MAX + 1);
    expect(readFormerNames([trap, null, 3, " ", long, "CRM"])).toEqual(["CRM"]);
    expect(readFormerNames(trap)).toEqual([]);
    expect(readFormerNames(Array(50).fill("CRM"))).toHaveLength(
      FORMER_NAMES_MAX
    );
  });
});

describe("sureKeys", () => {
  const item = (
    name: string,
    key: string | null,
    ...formerNames: string[]
  ) => ({
    name,
    key,
    formerNames,
  });
  it("keeps a key only when no other item claims it, or any of the item's names", () => {
    expect(
      sureKeys([item("B", "b", "A"), item("D", "d", "C"), item("E", null)])
    ).toEqual(["b", "d", null]);
    // A chain: a row called B is really C.
    expect(sureKeys([item("B", "b", "A"), item("C", "c", "b ")])).toEqual([
      null,
      null,
    ]);
    // A swap, a former name two items share, a key used twice.
    expect(sureKeys([item("L", "l", "R"), item("R", "r", "L")])).toEqual([
      null,
      null,
    ]);
    expect(sureKeys([item("B", "b", "Old"), item("C", "c", "Old")])).toEqual([
      null,
      null,
    ]);
    expect(sureKeys([item("B", "k"), item("C", "k"), item("D", "d")])).toEqual([
      null,
      null,
      "d",
    ]);
  });
});

describe("unreadFormerNames", () => {
  const item = (name: string, formerNames?: unknown[]) => ({
    name,
    ...(formerNames ? { formerNames } : {}),
  });
  it("names the items whose rename would be skipped, and only those", () => {
    const long = "x".repeat(TEMPLATE_NAME_MAX + 1);
    const views = [
      item("Read", ["Old"]),
      item("Long", [long]),
      item("Many", Array(FORMER_NAMES_MAX + 1).fill("Old")),
      ...Array(TEMPLATE_ITEMS_MAX - 3).fill(item("Plain")),
      item("Late, no rename"),
      item("Late", ["Old"]),
    ];
    expect(unreadFormerNames([views, undefined])).toBe(
      '"Long", "Many", "Late"'
    );
    expect(unreadFormerNames([[item("Read", ["Old"])]])).toBeNull();
    const moved = { name: "Moved", movedFrom: "crm" };
    expect(unreadFormerNames([[moved]])).toBeNull();
    expect(
      unreadFormerNames([[...Array(TEMPLATE_ITEMS_MAX).fill(item("P")), moved]])
    ).toBe('"Moved"');
    expect(unreadFormerNames([Array(9).fill(item("L", [long]))])).toBe(
      '"L", "L", "L", "L", "L" and 4 more'
    );
  });
});

describe("decideTemplateName", () => {
  it("renames a name the template gave, first install or several versions behind", () => {
    expect(decide("CRM")).toBe("rename");
    expect(decide("sales")).toBe("rename");
    expect(decide("CRM", "CRM")).toBe("rename");
  });

  it("the person's name always wins, even when it is an old template name", () => {
    expect(decide("Mes clients")).toBe("yours");
    // Renamed to Clients by an update, then put back by the person.
    expect(decide("CRM", "Clients")).toBe("yours");
  });

  it("asks for nothing when the template declares no former name", () => {
    expect(
      decideTemplateName({ live: "CRM", declared: "Clients", formerNames: [] })
    ).toBe("unasked");
    expect(decide("Clients")).toBe("same");
  });
});

describe("pickTemplateItemRow", () => {
  type Row = { id: string; name: string; stamp?: string };
  const pick = (rows: Row[], formerNames = ["Old"]) =>
    pickTemplateItemRow(rows, { name: "New", formerNames }, (r) => r)?.id;

  it("finds the installed one under its former name", () => {
    expect(pick([{ id: "a", name: "Old" }])).toBe("a");
  });

  it("knows a row the person renamed, over one that merely has the name", () => {
    expect(
      pick([
        { id: "mine", name: "New" },
        { id: "template", name: "My plan", stamp: "New" },
      ])
    ).toBe("template");
    expect(pick([{ id: "a", name: "My plan", stamp: "Old" }])).toBe("a");
  });

  it("a former name alone never takes a row the package did not make", () => {
    const made = (made?: boolean) =>
      pickTemplateItemRow(
        [{ name: "Old" }],
        { name: "New", formerNames: ["Old"] },
        (r) => ({ ...r, made })
      );
    expect(made(false)).toBe(undefined);
    expect(made(true)).toBeDefined();
  });

  it("never takes another item's row for a former name", () => {
    expect(pick([{ id: "a", name: "Old", stamp: "Something else" }])).toBe(
      undefined
    );
  });
});

describe("a playbook's key", () => {
  type Row = { id: string; name: string; stamp?: string; key?: string };
  const pick = (rows: Row[]) =>
    pickTemplateItemRow(
      rows,
      { name: "New", formerNames: ["Old"], key: "win-deal" },
      (r) => r
    )?.id;

  it("decides alone when the row has one, whatever the names say", () => {
    expect(
      pick([
        { id: "named", name: "New", stamp: "New", key: "other" },
        { id: "keyed", name: "Mine", stamp: "Older still", key: "win-deal" },
      ])
    ).toBe("keyed");
    expect(pick([{ id: "a", name: "New", key: "other" }])).toBe(undefined);
    expect(pick([{ id: "a", name: "Old" }])).toBe("a");
  });
});

describe("sureFormerNames", () => {
  const sure = (...items: Array<[string, string[]]>) =>
    sureFormerNames(
      items.map(([name, formerNames]) => ({ name, formerNames }))
    );

  it("drops a former name that also names another item: a chain, a swap, a share", () => {
    expect(sure(["B", ["A"]], ["C", ["b"]])).toEqual([["A"], []]);
    expect(sure(["B", ["A"]], ["A", ["B"]])).toEqual([[], []]);
    expect(sure(["B", ["Old"]], ["C", ["Old", "Older"]])).toEqual([
      [],
      ["Older"],
    ]);
  });
});

describe("a view's or a playbook's label stamp", () => {
  // Its stamp keeps the template's word ("Engagements"); the label it last
  // gave ("Chantiers") is stamped beside it.
  const label = (live: string, declared: string, stampedLabel?: string) =>
    decideTemplateName({
      live,
      declared,
      formerNames: declared === "Engagements" ? ["Chantiers"] : ["Engagements"],
      stamp: "Engagements",
      label: stampedLabel ?? null,
    });

  it("a row that shows its label is still the template's", () => {
    // Mutation: compare `live` with `stamp` even when a label stamp exists →
    // "Chantiers" ≠ "Engagements" reads as the person's, never given back.
    expect(label("Chantiers", "Engagements", "Chantiers")).toBe("rename");
    expect(label("Engagements", "Chantiers")).toBe("rename");
    expect(label("Chantiers", "Chantiers", "Chantiers")).toBe("same");
  });

  it("a name the person gave stays theirs, label or not", () => {
    // Mutation: drop the label from the comparison → "Mes chantiers" vs the
    // stamp still says yours, but a row renamed from its label would not.
    expect(label("Mes chantiers", "Engagements", "Chantiers")).toBe("yours");
    expect(label("Mes chantiers", "Chantiers")).toBe("yours");
    // The template's own word, when the label is what it last gave, is a
    // former name only: the person typed it back, it is theirs.
    expect(
      decideTemplateName({
        live: "Engagements",
        declared: "Chantiers",
        formerNames: ["Engagements"],
        stamp: "Engagements",
        label: "Chantiers",
      })
    ).toBe("yours");
  });

  it("an unstamped row showing one of the item's labels is the item", () => {
    // Mutation: ignore `labels` in pickTemplateItemRow → no row is found and
    // the template would make the view a second time.
    const rows = [{ name: "Chantiers", stamp: null as string | null }];
    expect(
      pickTemplateItemRow(
        rows,
        { name: "Engagements", formerNames: [], labels: ["Chantiers"] },
        (r) => r
      )
    ).toBe(rows[0]);
    expect(
      pickTemplateItemRow(
        rows,
        { name: "Engagements", formerNames: [] },
        (r) => r
      )
    ).toBeUndefined();
  });
});
