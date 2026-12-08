/**
 * "Use it for…" as drawn (design f1979d03 §3, states b): one step at a
 * time; each place marked Replaces (with what is there now and who chose
 * it) or Adds; nothing chosen in "Who sees it"; the confirm step shows the
 * chain nearest first with the replaced look struck through as a door to
 * its cell, says who keeps a nearer choice, and holds ONE filled button,
 * disabled while what it replaces is unread or could not be read. Opened
 * from a kind, the same sheet asks for the part, then the cell.
 *
 * Drawn through `UseItForBody` (the answers and reads handed in); the write
 * it sends is `writeOf`'s, tested in `use-it-for-model.test.ts`.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../../../../lib/trpc", () => ({ trpc: {} }));
vi.mock("./use-kind-looks", () => ({ useKindLookRows: () => ({}) }));

import { en } from "./copy";
import type { KindLookRow, PartLook } from "./kind-looks-model";
import { UseItForBody, type UseItForBodyProps } from "./use-it-for";
import type { UseItForAnswers } from "./use-it-for-model";

const fill = (s: string, vars: Record<string, string | number>) =>
  s.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k]));
/** The markup escapes `&`, `<`, `>` and `"`; the catalog's ’ stays. */
const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const part = (
  name: string,
  cellKey: string | null,
  chosenBy: PartLook["chosenBy"]
): PartLook => ({
  name,
  cellKey,
  chosenBy,
  source:
    chosenBy === "you"
      ? "user"
      : chosenBy === "space"
        ? "workspace"
        : chosenBy === "pod"
          ? "pod"
          : "default",
});
const DEFAULT = part("Synap default", null, "builtIn");
const BOARD = part("Deal board v2", "generated:deal-board", "pod");
const CELL = "generated:deal-dashboard";

const row = (
  slug: string,
  name: string,
  card: PartLook,
  over: Partial<KindLookRow> = {}
): KindLookRow => ({
  slug,
  name,
  workspaceId: null,
  look: { card, detail: DEFAULT },
  chosenBy: card.chosenBy,
  ...over,
});
const DEAL = row("deal", "Deal", BOARD);
const KINDS = [
  row("account", "Account", DEFAULT),
  DEAL,
  row("lead", "Lead", part("Deal dashboard", CELL, "pod")),
  row("person", "Person", DEFAULT, { look: null, chosenBy: null }),
];
const SPACES = [{ id: "s1", name: "Sales" }];

const read = <T,>(
  data: T,
  over: Partial<{ isLoading: boolean; isError: boolean }> = {}
) => ({
  data,
  isLoading: false,
  isError: false,
  retry: () => {},
  ...over,
});
const ANSWERS: UseItForAnswers = {
  kindSlug: null,
  part: "card",
  cellKey: CELL,
  who: null,
  spaceId: null,
};

const draw = (over: Partial<UseItForBodyProps> = {}) =>
  renderToStaticMarkup(
    <UseItForBody
      entry={{
        from: "cell",
        cellKey: CELL,
        cellName: "Deal dashboard",
        part: "card",
      }}
      answers={ANSWERS}
      onAnswer={() => {}}
      needle=""
      onNeedle={() => {}}
      showAll={false}
      onShowAll={() => {}}
      kind={null}
      kinds={read(KINDS)}
      looksFailed={false}
      onRetryLooks={() => {}}
      cells={read([])}
      spaces={read(SPACES)}
      now={null}
      onRetryNow={() => {}}
      readSlugs={[]}
      states={new Map()}
      isPending={false}
      onConfirm={() => {}}
      onClose={() => {}}
      {...over}
    />
  );

/**
 * A place's whole row, from its `<button` (the `disabled=""` attribute sits
 * before `data-place`) to its end. Assert the ATTRIBUTE, never the word: the
 * row's Tailwind classes hold `disabled:` variants on every row.
 */
const placeRow = (out: string, name: string) => {
  const at = out.indexOf(`data-place="${name}"`);
  if (at < 0) return null;
  const from = out.lastIndexOf("<button", at);
  return out.slice(from, out.indexOf("</button>", at));
};
const DISABLED = 'disabled=""';

describe("Use it for…, from a cell: where", () => {
  it("lists the kinds it fits, each marked Replaces (what, who) or Adds; never one it already draws", () => {
    const out = draw();
    expect(out).toContain('data-step="where"');
    expect(out).toContain(en["use.where.fits"]);
    // As drawn: "Deal · card", what is there now, a short mark.
    const deal = placeRow(out, "Deal · card");
    expect(deal).toContain('data-mark="replaces"');
    expect(deal).toContain(`>${en["use.mark.replaces"]}<`);
    expect(deal).toContain("Now: Deal board v2, chosen by the pod");
    expect(placeRow(out, "Account · card")).toContain('data-mark="adds"');
    expect(placeRow(out, "Account · card")).toContain(
      esc(en["use.now.default"])
    );
    // Lead's card is already this cell: it is in Used in, not offered.
    expect(placeRow(out, "Lead · card")).toBeNull();
    // An unread look is said, and not pickable (never guessed as Adds).
    expect(placeRow(out, "Person · card")).toContain('data-mark="unknown"');
    expect(placeRow(out, "Person · card")).toContain(DISABLED);
    expect(placeRow(out, "Account · card")).not.toContain(DISABLED);
    // Nothing further is drawn before a place is picked.
    expect(out).not.toContain(en["use.who"]);
    expect(out).not.toContain("data-callout=");
  });

  it("a kind whose change waits for review is marked so and not pickable", () => {
    const out = draw({
      states: new Map([["deal", { kind: "proposed", proposalId: "p1" }]]),
    });
    expect(placeRow(out, "Deal · card")).toContain('data-mark="pending"');
    expect(placeRow(out, "Deal · card")).toContain(DISABLED);
  });

  it("loading, failed and none are three different things", () => {
    const loading = draw({ kinds: read([], { isLoading: true }) });
    expect(loading).toContain("shimmer-pulse");
    expect(loading).not.toContain("data-place=");
    const failed = draw({ kinds: read([], { isError: true }) });
    expect(failed).toContain(esc(en["use.kindsFailed"]));
    expect(failed).not.toContain("This cell already draws");
    const none = draw({ kinds: read([KINDS[2]!]) });
    expect(none).toContain(
      esc("This cell already draws the card of every kind.")
    );
    expect(none).not.toContain(esc(en["use.kindsFailed"]));
  });
});

describe("Use it for…, who sees it", () => {
  it("folds the place to its answer and chooses nothing for the person", () => {
    const out = draw({
      answers: { ...ANSWERS, kindSlug: "deal" },
      kind: DEAL,
    });
    expect(out).toContain('data-step="who"');
    expect(out).toContain("Deal · card");
    expect(out).toContain(en["use.who.user"]);
    // The viewer's one space is named, as drawn ("Everyone in Sales").
    expect(out).toContain(fill(en["use.who.everyoneIn"], { space: "Sales" }));
    expect(out).toContain(en["use.who.pod"]);
    expect(out).not.toMatch(/<input[^>]*type="radio"[^>]*checked/);
    expect(out).not.toContain("data-callout=");
  });
});

describe("Use it for…, confirm", () => {
  const confirm = (
    who: "user" | "workspace" | "pod",
    now: UseItForBodyProps["now"]
  ) =>
    draw({
      answers: {
        ...ANSWERS,
        kindSlug: "deal",
        who,
        spaceId: who === "workspace" ? "s1" : null,
      },
      kind: DEAL,
      now,
    });
  // `use.submit`, card arm, for Deal.
  const submit = "Use for Deal cards";

  it("replaces: the new choice first, the replaced look struck through as a door to its cell", () => {
    const out = confirm("pod", BOARD);
    expect(out).toContain('data-step="confirm"');
    expect(out).toContain('data-outcome="replaces"');
    expect(out).toContain('data-callout="replaces"');
    expect(out).toContain("Replaces, for the whole pod");
    expect(out).toContain("Deal dashboard · The pod (new)");
    // Who sees it stays in view, with the choice made.
    expect(out).toMatch(
      /<input[^>]*value="pod"[^>]*checked|<input[^>]*checked[^>]*value="pod"/
    );
    expect(out).toMatch(
      /href="\/display\/blocks\/cells\/generated%3Adeal-board"[^>]*data-current="struck"|data-current="struck"[^>]*href="\/display\/blocks\/cells\/generated%3Adeal-board"/
    );
    expect(out).toContain("<s ");
    expect(out.indexOf("Deal dashboard · The pod (new)")).toBeLessThan(
      out.indexOf("Deal board v2 · The pod")
    );
    expect(out).toContain(esc(en["use.nearer.pod"]));
    expect(out).toContain(esc(en["use.applies"]));
    // ONE filled button, naming the act, enabled.
    const button = out.slice(out.lastIndexOf("<button", out.indexOf(submit)));
    expect(button.slice(0, button.indexOf(">"))).not.toContain(DISABLED);
  });

  it("keeps: a nearer choice stays first and is not struck", () => {
    const mine = part("My deal card", "generated:mine", "you");
    const out = confirm("pod", mine);
    expect(out).toContain('data-outcome="keeps"');
    expect(out).toContain('data-current="kept"');
    expect(out).not.toContain("<s ");
    expect(out).toContain(esc(en["use.mark.keeps"]));
    expect(out.indexOf("My deal card · You")).toBeLessThan(
      out.indexOf("Deal dashboard · The pod (new)")
    );
    expect(out).toContain(
      esc("Your own choice is nearer: you keep seeing My deal card.")
    );
  });

  it("adds: over Synap's default nothing is struck", () => {
    const out = confirm("user", DEFAULT);
    expect(out).toContain('data-outcome="adds"');
    expect(out).toContain("Deal dashboard · You (new)");
    expect(out).toContain("Adds, for you");
    expect(out).toContain(esc(en["use.adds"]));
    expect(out).not.toContain("data-current=");
  });

  it("a space: names it, and writes nothing while what it shows now is unread or failed", () => {
    const space = part("Deal pipeline v3", "generated:pipe", "space");
    const ok = confirm("workspace", space);
    expect(ok).toContain("Deal dashboard · Sales (new)");
    expect(ok).toContain("Replaces, for Sales");
    expect(ok).toContain("Deal pipeline v3 · Sales");
    expect(ok).toContain(fill(en["use.nearer.workspace"], { space: "Sales" }));
    const disabledSubmit = (out: string) => {
      const at = out.lastIndexOf("<button", out.indexOf(submit));
      return out.slice(at, out.indexOf(">", at));
    };
    expect(disabledSubmit(ok)).not.toContain(DISABLED);
    const reading = confirm("workspace", null);
    expect(reading).toContain(esc(fill(en["use.reading"], { space: "Sales" })));
    expect(disabledSubmit(reading)).toContain(DISABLED);
    const failed = confirm("workspace", "failed");
    expect(failed).toContain(
      esc(fill(en["use.readFailed"], { space: "Sales" }))
    );
    expect(disabledSubmit(failed)).toContain(DISABLED);
  });
});

describe("Use it for…, from a kind's look (the same sheet)", () => {
  const cells = [
    {
      typeKey: "generated:deal-board",
      name: "Deal board v2",
      contentKind: "entity-card",
    },
    { typeKey: CELL, name: "Deal dashboard", contentKind: "entity-card" },
    {
      typeKey: "generated:deal-page",
      name: "Deal page",
      contentKind: "entity-detail",
    },
  ];
  const fromKind = (answers: Partial<UseItForAnswers>) =>
    draw({
      entry: { from: "kind", kind: DEAL },
      answers: {
        kindSlug: "deal",
        part: null,
        cellKey: null,
        who: null,
        spaceId: null,
        ...answers,
      },
      kind: DEAL,
      cells: read(cells),
    });

  it("asks for the part first, each marked with what it replaces", () => {
    const out = fromKind({});
    expect(out).toContain(en["use.where.part"]);
    expect(placeRow(out, "Card")).toContain('data-mark="replaces"');
    expect(placeRow(out, "Detail")).toContain('data-mark="adds"');
  });

  it("then the cells made for that part, never the one drawing it now", () => {
    const out = fromKind({ part: "card" });
    expect(placeRow(out, "Deal dashboard")).not.toBeNull();
    expect(placeRow(out, "Deal board v2")).toBeNull();
    expect(placeRow(out, "Deal page")).toBeNull();
  });
});
