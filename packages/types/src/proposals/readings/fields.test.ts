/**
 * The shared field reading and the one sentence, on the shape each kind of
 * request is stored in (names and ids invented): every field ends in shown,
 * other or withheld, a value nothing recorded is never "empty", a secret's
 * value is nowhere, and the sentence says only what approving does.
 */
import { afterEach, describe, expect, it } from "vitest";
import { catalogProblems, setAmbientCatalogLocale } from "../../i18n/index.js";
import {
  changeSentence,
  sameChange,
  type ChangeSentenceRow,
} from "./change-sentence.js";
import { changeCopy } from "./change-copy.js";
import {
  fieldLine,
  fieldsView,
  groupLines,
  type FieldGroup,
} from "./fields.js";

afterEach(() => setAmbientCatalogLocale("en"));

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

// ── Stored requests ──────────────────────────────────────────────────────────

/** What the gate stores: the payload inside its envelope. */
const gated = (
  targetType: string,
  proposalType: string,
  data: Record<string, unknown>,
  more: Partial<ChangeSentenceRow> = {}
): ChangeSentenceRow => ({
  targetType,
  proposalType,
  targetId: id(1),
  data: { targetType, changeType: proposalType, targetId: id(1), data },
  request: { data },
  review: { changes: [] },
  ...more,
});

const finding = (
  n: number,
  status = "fixed",
  from: string | null = "open"
) => ({
  ref: id(100 + n),
  id: id(100 + n),
  subject: { kind: "finding", name: `Finding ${n}` },
  patch: { properties: { status }, expectedStatus: "open" },
  before: { properties: { status: from } },
});

const packItem = (
  n: number,
  kind: string,
  properties: Record<string, unknown>,
  before: Record<string, unknown> = {}
) => ({
  ref: id(100 + n),
  id: id(100 + n),
  subject: { kind, name: `Thing ${n}` },
  patch: { properties },
  before: { properties: before },
});

const updatePack = (
  items: unknown[],
  more: Record<string, unknown> = {}
): ChangeSentenceRow => {
  const data = { schema: 1, batchId: id(9), items };
  return gated("entity", "update_pack", data, {
    data: { summary: "Update pack", data, ...more },
  });
};

const findings = (n: number, status?: string) =>
  Array.from({ length: n }, (_, i) => finding(i, status));

const cleanupItem = (n: number, action: string, kind: string) => ({
  ref: `${action}:${id(200 + n)}`,
  action,
  subject: { kind, id: id(200 + n), name: `Thing ${n}` },
  reversible: false,
  risk: "irreversible",
  evidence: { createdAt: "2026-10-01T00:00:00.000Z", lastActivityAt: null },
  snapshot: { updatedAt: "2026-10-01T00:00:00.000Z" },
});

/** Rows as `buildProposalChanges` lists them, for these payload keys. */
const listed = (data: object, keys: string[]) => ({
  changes: keys.map((path) => ({
    path,
    label: path,
    operation: "create",
    after: (data as Record<string, unknown>)[path],
  })),
});

const graph = (operations: object[], more: object = {}): ChangeSentenceRow => {
  const data = {
    source: "capture",
    graphSource: "capture",
    operations,
    ...more,
  };
  return {
    targetType: "entity",
    proposalType: "capture.graph",
    targetId: id(1),
    data,
    request: { data },
    review: { changes: [], graph: { entities: [], relations: [] } },
  };
};

const note = (n: number) => ({
  op: "create_entity",
  ref: `n${n}`,
  profileSlug: "note",
  title: `Note ${n}`,
  properties: { topic: "Pricing" },
});
const NOTES = Array.from({ length: 14 }, (_, i) => note(i));
const RECORDING = { documentId: id(50), mimeType: "audio/mp4", size: 1 };

const NEW_NOTE = {
  id: id(1),
  profileSlug: "note",
  title: "Pricing call",
  properties: { topic: "Pricing" },
  resolvedWorkspaceId: id(2),
};
const FILING = {
  id: id(1),
  projectId: id(1),
  projectName: "Launch",
  entityIds: [id(11), id(12), id(13)],
  entityKind: "question",
};
const RUN = { id: id(1), playbookId: id(1), parameters: { week: 12 } };
const ENABLE = {
  containerId: id(1),
  skillIds: [id(21), id(22)],
  skillId: id(21),
  summary: "Turn on Web tools: Read, Search",
  targetName: "Web tools",
};
const COMPUTER = {
  id: id(3),
  computerId: id(3),
  computerName: "Studio",
  capabilityKey: "hyperframes",
  kind: "tool",
  action: "install",
  version: "2",
};
const ROLE = {
  entityId: id(1),
  entityTitle: "Léa Martin",
  profileSlug: "lead",
  workspaceId: null,
  contextEntityId: null,
  status: "new",
  properties: { source: "Fair" },
};
const GUIDELINE = {
  userId: id(4),
  sourceId: id(4),
  clusterKey: "k",
  scopeKind: "default",
  scopeRef: null,
  workspaceId: null,
  text: "File invoices under Finance.",
  addition: "File invoices under Finance.",
  supersedesGuidelineId: null,
  currentText: null,
  evidence: { corrections: 3, proposals: 3 },
};

/** Keyed by the stored `proposalType`: the kinds seen waiting on a live pod. */
const STORED: Record<string, ChangeSentenceRow> = {
  create: gated("entity", "create", NEW_NOTE, {
    targetName: "Pricing call",
    review: {
      changes: [
        ...listed(NEW_NOTE, ["title", "profileSlug"]).changes,
        { path: "properties.topic", operation: "create", after: "Pricing" },
      ],
    },
  }),
  update: gated(
    "entity",
    "update",
    { id: id(1), properties: { phone: "+33 5 00", city: "Bordeaux" } },
    {
      targetName: "Acme",
      targetProfileSlug: "supplier",
      review: {
        changes: [
          {
            path: "properties.phone",
            operation: "update",
            before: "+33 1 00",
            after: "+33 5 00",
          },
          {
            path: "properties.city",
            operation: "update",
            before: null,
            after: "Bordeaux",
          },
        ],
      },
    }
  ),
  "capture.graph": graph(NOTES, { sourceFile: RECORDING }),
  file_entities: gated("project", "file_entities", FILING, {
    targetName: "Launch",
    review: listed(FILING, ["projectName", "entityIds", "entityKind"]),
  }),
  run: gated("playbook", "run", RUN, {
    targetName: "Weekly report",
    review: listed(RUN, ["parameters"]),
  }),
  cleanup_pack: {
    targetType: "pod_hygiene",
    proposalType: "cleanup_pack",
    targetId: id(1),
    data: {
      schema: 2,
      items: [
        cleanupItem(1, "close_session", "session"),
        cleanupItem(2, "close_session", "session"),
        cleanupItem(3, "archive_automation", "automation"),
      ],
    },
    review: { changes: [] },
  },
  update_pack: updatePack(findings(44)),
  "capability.enable": {
    targetType: "capability",
    proposalType: "capability.enable",
    targetId: id(1),
    data: ENABLE,
    review: listed(ENABLE, ["containerId", "skillIds", "skillId"]),
  },
  transition: gated(
    "entity",
    "transition",
    { id: id(1), property: "status", to: "fixed", expectedFrom: "open" },
    {
      targetName: "Login fails",
      targetProfileSlug: "finding",
      statusMove: {
        from: { key: "open", label: "Open", category: "active" },
        to: { key: "fixed", label: "Fixed", category: "active" },
      },
    }
  ),
  request: gated("installation", "request", COMPUTER, {
    review: listed(COMPUTER, ["computerName", "capabilityKey", "action"]),
  }),
  delete: gated(
    "view",
    "delete",
    { id: id(1), name: "Old newsletter" },
    {
      targetName: "Old newsletter",
      review: {
        changes: [
          { path: "name", operation: "delete", before: "Old newsletter" },
        ],
        removal: { name: "Old newsletter", kind: "list", recoverable: false },
      },
    }
  ),
  attach: gated("facet", "attach", ROLE, {
    targetName: "Léa Martin",
    review: {
      changes: [
        ...listed(ROLE, ["entityTitle", "status"]).changes,
        { path: "properties.source", operation: "create", after: "Fair" },
      ],
    },
  }),
  "governance.structure_guideline": {
    targetType: "governance",
    proposalType: "governance.structure_guideline",
    targetId: id(4),
    data: GUIDELINE,
    review: listed(GUIDELINE, ["text", "addition", "scopeKind"]),
  },
};

const payloadOf = (row: ChangeSentenceRow) =>
  (row.request?.data ?? row.data) as Record<string, unknown>;

// ── The fields ───────────────────────────────────────────────────────────────

/** Every key a payload (or one item's patch) holds, its bags opened. */
function keysOf(bag: Record<string, unknown>): string[] {
  return Object.entries(bag).flatMap(([key, value]) => {
    if (value === undefined) return [];
    if (key === "properties")
      return Object.keys(value as object).map((k) => `properties.${k}`);
    if (key === "deleteProperties")
      return (value as string[]).map((k) => `properties.${k}`);
    return [key];
  });
}

const pathsOf = (g: FieldGroup) =>
  [...g.shown, ...g.other, ...g.withheld].map((r) => r.path);

const update = (changes: unknown[], more: object = {}) =>
  fieldsView(
    { targetId: id(1), proposalType: "update", review: { changes }, ...more },
    {}
  )!;

describe("every field of a stored request is said somewhere", () => {
  it.each(Object.entries(STORED))("%s", (_kind, row) => {
    const payload = payloadOf(row);
    const view = fieldsView(row, payload)!;
    expect(view).not.toBeNull();
    const items = (payload.operations ?? payload.items) as
      Array<Record<string, unknown>> | undefined;
    if (!items) {
      const missing = keysOf(payload).filter(
        (key) => !pathsOf(view).includes(key)
      );
      expect(missing).toEqual([]);
      return;
    }
    expect(view.unreadable).toBe(0);
    expect(view.records).toHaveLength(items.length);
    items.forEach((item, i) => {
      // A cleanup's item is an act on a subject: it holds no field.
      const bag = (item.patch ?? (item.op ? item : {})) as typeof item;
      const said = pathsOf(view.records[i]!);
      expect(keysOf(bag).filter((key) => !said.includes(key))).toEqual([]);
      expect(view.records[i]!.act).toBe(item.action ?? item.op ?? "update");
    });
  });
});

describe("before and after", () => {
  const city = (change: object) =>
    update([
      {
        path: "properties.city",
        label: "City",
        operation: "update",
        ...change,
      },
    ]).shown[0]!;

  it.each([
    [{ before: "Lyon", after: "Bordeaux" }, "City: Lyon → Bordeaux"],
    [{ before: null, after: "Bordeaux" }, "City: empty → Bordeaux"],
    [{ after: "Bordeaux" }, "City: not recorded → Bordeaux"],
    [{ before: "Lyon", after: null }, "City: Lyon → removed"],
    [{ after: "" }, "City: not recorded → removed"],
    [{ operation: "delete", before: "Lyon" }, "City: Lyon → removed"],
    [{ operation: "create", after: "Bordeaux" }, "City: Bordeaux"],
  ])("%j", (change, line) => {
    expect(fieldLine(city(change))).toBe(line);
  });

  it("in French", () => {
    setAmbientCatalogLocale("fr");
    expect(fieldLine(city({ after: "Bordeaux" }))).toBe(
      "City\u00a0: non enregistré → Bordeaux"
    );
  });

  it("asking for the value it has is no change, and is still listed", () => {
    const view = update([
      { path: "title", operation: "update", before: "A", after: "A" },
    ]);
    expect(view.shown).toEqual([]);
    expect(view.other.map((r) => r.state)).toEqual(["same"]);
    expect(groupLines(view)).toEqual([]);
  });
});

describe("what is never said", () => {
  it("a secret changes, its value is nowhere", () => {
    const view = update([
      {
        path: "properties.api_key",
        operation: "update",
        before: "sk-old",
        after: "sk-new",
      },
      {
        path: "config",
        operation: "update",
        after: { auth: { password: "hunter2" } },
      },
      { path: "stored", operation: "update", after: '{"clientSecret":"shh"}' },
    ]);
    expect(view.withheld.map((w) => w.path)).toEqual([
      "properties.api_key",
      "config",
      "stored",
    ]);
    expect(JSON.stringify(view)).not.toMatch(/sk-|hunter2|shh/);
    expect(groupLines(view)[2]).toBe("Stored: changes, its value is hidden");
  });

  it("a record the pod did not name is not named, nor its id shown", () => {
    const change = {
      path: "properties.supplier",
      operation: "update",
      after: { id: id(7), title: "Private supplier" },
    };
    const hidden = update([change]);
    expect(hidden.shown[0]!.after).toBe("a record that can’t be named here");
    expect(JSON.stringify(hidden)).not.toMatch(/Private supplier|000000007/);
    const named = update([change], {
      objectRefs: { x: { id: id(7), kind: "entity", name: "Acme" } },
    });
    expect(named.shown[0]!.after).toBe("Acme");
  });

  it("names written beside ids deeper in a value are not copied out", () => {
    const view = update([
      {
        path: "steps",
        operation: "update",
        after: [{ title: "Private", by: { id: id(7) } }, { title: "Two" }],
      },
    ]);
    expect(view.shown[0]!.after).toBe("2 items");
  });

  it.each([
    ["resourceKind", "view", "View"],
    ["visibility", "share_view", "Share view"],
    ["surface", "cell-instance", "Cell instance"],
    ["verb", "market.install", "Market install"],
    ["properties.stage_of_work", "in_review", "In review"],
    ["scopes", ["read_notes", "Plain words"], "Read notes, Plain words"],
  ])("a machine's token is put in words: %s", (path, after, words) => {
    expect(update([{ path, operation: "update", after }]).shown[0]!.after).toBe(
      words
    );
  });

  it.each([
    ["title", "share_view"],
    ["properties.shape", "x-ray"],
    ["properties.website", "acme.example"],
    ["fileName", "notes.md"],
    ["properties.note", "a_b is a variable"],
  ])("what a person wrote is left as it is: %s", (path, after) => {
    expect(update([{ path, operation: "update", after }]).shown[0]!.after).toBe(
      after
    );
  });

  it("how the request travels is no change; a new text left off the list is", () => {
    const view = fieldsView(
      { proposalType: "update", targetId: id(1), review: { changes: [] } },
      {
        id: id(1),
        op: "share_view",
        resourceType: "view",
        resourceId: id(7),
        global: false,
        content: "New text",
      }
    )!;
    expect(view.other.filter((r) => !r.bookkeeping).map((r) => r.path)).toEqual(
      ["content"]
    );
    expect(groupLines(view)).toEqual(["Content: New text"]);
  });

  it("no list from the pod: no reading made from the raw request", () => {
    expect(fieldsView({ proposalType: "update" }, { title: "X" })).toBeNull();
  });
});

// ── The sentence ─────────────────────────────────────────────────────────────

const nbsp = (text: string) =>
  text.replace(/« /g, "«\u00a0").replace(/ (»|:)/g, "\u00a0$1");

describe("one sentence, by kind", () => {
  it.each<[string, string, string]>([
    [
      "create",
      "Adds the note “Pricing call”",
      "Ajoute la note « Pricing call »",
    ],
    [
      "update",
      "Changes the supplier “Acme”: phone, city",
      "Modifie l’élément Supplier « Acme » : phone, city",
    ],
    [
      "capture.graph",
      "Adds 14 notes, from one recording",
      "Ajoute 14 notes, à partir d’un seul enregistrement",
    ],
    [
      "update_pack",
      "Marks 44 findings as fixed",
      "Passe 44 findings au statut « Fixed »",
    ],
    [
      "transition",
      "Marks the finding “Login fails” as fixed",
      "Passe l’élément Finding « Login fails » au statut « Fixed »",
    ],
    [
      "delete",
      "Deletes the list “Old newsletter”: can’t be undone",
      "Supprime l’élément List « Old newsletter » : irréversible",
    ],
  ])("%s", (kind, english, french) => {
    expect(changeSentence([STORED[kind]!])).toBe(english);
    setAmbientCatalogLocale("fr");
    expect(changeSentence([STORED[kind]!])).toBe(nbsp(french));
  });

  it.each<[string, string]>([
    ["file_entities", "Files 3 questions into the project “Launch”"],
    ["capability.enable", "Turns on 2 tools of “Web tools”"],
  ])("%s", (kind, english) => {
    expect(changeSentence([STORED[kind]!])).toBe(english);
  });

  it("a cleanup says each act and its count", () => {
    expect(changeSentence([STORED.cleanup_pack!])).toMatch(
      /^Close 2 idle \w+; archive 1 \w+ that never ran$/
    );
  });

  it.each([
    ["run", "Weekly report"],
    ["attach", "Léa Martin"],
    ["request", "computer name"],
    ["governance.structure_guideline", "addition"],
  ])("%s takes the general form: its title, then its fields", (kind, part) => {
    const said = changeSentence([STORED[kind]!]);
    expect(said).toContain(part);
    expect(said).toContain(": ");
    expect(said).not.toMatch(/^(Changes|Adds)/);
  });
});

describe("the sentence counts what approving does", () => {
  it("not the items left out, nor those that already hold the value", () => {
    const items = [...findings(3), finding(9, "fixed", "fixed")];
    const row = updatePack(items, {
      dispositions: { [items[0]!.ref]: { status: "reject" } },
    });
    expect(changeSentence([row])).toBe("Marks 2 findings as fixed");
  });

  it("an item that cannot be read is said, never dropped", () => {
    expect(changeSentence([updatePack([...findings(2), { bad: 1 }])])).toBe(
      "Marks 2 findings as fixed; holds 1 change that can’t be read"
    );
  });

  it("everything left out: nothing", () => {
    const [one] = findings(1);
    const row = updatePack([one], {
      dispositions: { [one!.ref]: { status: "reject" } },
    });
    expect(changeSentence([row])).toBe("Changes nothing");
  });

  it("two values: each its own count; more: the field", () => {
    expect(
      changeSentence([updatePack([finding(1), finding(2, "superseded")])])
    ).toBe(
      "Marks the finding “Finding 1” as fixed; marks the finding “Finding 2” as superseded"
    );
    const many = ["fixed", "superseded", "open"].map((s, i) =>
      finding(i, s, null)
    );
    expect(changeSentence([updatePack(many)])).toBe(
      "Changes the status of 3 findings"
    );
  });

  const onTwo = (field: string, value: unknown) =>
    changeSentence([
      updatePack([1, 2].map((n) => packItem(n, "task", { [field]: value }))),
    ]);

  it("a yes or no and a choice are said", () => {
    expect(onTwo("billable", true)).toBe("Sets billable to “Yes” on 2 tasks");
    expect(onTwo("priority", "high")).toBe(
      "Sets priority to “High” on 2 tasks"
    );
    expect(onTwo("due", "2020-03-05")).toBe(
      "Sets due to “5 Mar 2020” on 2 tasks"
    );
  });

  it.each([
    ["pin", "4821"],
    ["pin", 4821],
    ["note", "the door code is hunter2"],
    ["status", "the door code is hunter2"],
    ["city", "Lyon"],
    ["brief", "A long text about the plan. ".repeat(20)],
  ])("a free text or a number is never quoted: %s", (field, value) => {
    expect(onTwo(field, value)).toBe(`Changes the ${field} of 2 tasks`);
  });

  it("a kind is said by the word the request holds for it", () => {
    const data = {
      schema: "delete_pack/1",
      batchId: id(9),
      filedAt: "2026-10-01T00:00:00.000Z",
      total: 2,
      kinds: [{ kind: "finding", count: 2, name: "Problem" }],
      items: [1, 2].map((n) => ({ ref: id(n), name: null, kind: "finding" })),
    };
    expect(changeSentence([gated("entity", "delete_pack", data)])).toBe(
      "Deletes 2 problems"
    );
  });

  it("different fields: named, past three counted, a cleared one said", () => {
    const items = [
      packItem(1, "supplier", { phone: "1", city: "Lyon" }),
      packItem(2, "supplier", { phone: null }, { phone: "2" }),
      packItem(3, "supplier", { siret: "3", country: "FR" }),
    ];
    expect(changeSentence([updatePack(items)])).toBe(
      "Changes 3 suppliers: phone, city, phone (cleared) and 2 other fields"
    );
  });

  it("a secret is named, never its value", () => {
    const said = changeSentence([
      updatePack([packItem(1, "supplier", { password: "hunter2" })]),
    ]);
    expect(said).toBe(
      "Changes the supplier “Thing 1”: password (value hidden)"
    );
  });

  it("a graph: links, roles, and only what is new", () => {
    const row = graph([
      note(1),
      note(2),
      {
        ...note(3),
        existingEntityId: id(3),
        facets: [{ profileSlug: "lead" }],
      },
      {
        op: "create_relation",
        type: "about",
        sourceRef: "n1",
        targetRef: "n2",
      },
    ]);
    expect(changeSentence([row])).toMatch(/^Adds 2 notes, 1 \w+ and 1 \w+$/);
  });

  it("a link to an item left out is not made", () => {
    const row = graph(
      [
        note(1),
        note(2),
        { op: "create_relation", type: "a", sourceRef: "n1", targetRef: "n2" },
      ],
      { dispositions: { n2: { status: "reject" } } }
    );
    expect(changeSentence([row])).toBe("Adds the note “Note 1”");
  });
});

describe("a group of requests", () => {
  it("counts a record once, whatever number of requests change it", () => {
    expect(changeSentence([STORED.transition!, STORED.transition!])).toBe(
      "Marks the finding “Login fails” as fixed"
    );
  });

  it("says what goes first", () => {
    expect(
      changeSentence([STORED.create!, STORED.update!, STORED.delete!])
    ).toBe(
      "Deletes the list “Old newsletter”: can’t be undone; adds the note “Pricing call”; changes the supplier “Acme”: phone, city"
    );
  });

  it('leaves out "can’t be undone" when the page says it beside', () => {
    expect(changeSentence([STORED.delete!], { undoneSaid: true })).toBe(
      "Deletes the list “Old newsletter”"
    );
  });

  it("the names alone, only when every request makes the same change", () => {
    const again = { ...STORED.transition!, targetId: id(7) };
    expect(sameChange([STORED.transition!, again])).toEqual([
      "Login fails",
      "Login fails",
    ]);
    expect(sameChange([STORED.transition!, STORED.update!])).toBeNull();
    // Many records in one request, or a title of its own: never one name.
    expect(sameChange([STORED.update_pack!])).toBeNull();
    expect(
      sameChange([{ ...STORED.update!, listOmitted: { fields: ["phone"] } }])
    ).toBeNull();
  });

  it("one recording only when every request came from it", () => {
    const twice = [STORED["capture.graph"]!, STORED["capture.graph"]!];
    expect(changeSentence(twice)).toBe("Adds 28 notes, from one recording");
    expect(changeSentence([twice[0]!, STORED.create!])).toBe("Adds 15 notes");
  });

  it("what cannot be said gives the kind and the count, not a guess", () => {
    const share = (n: number) =>
      gated("share", "create", { id: id(n) }, { targetName: `Site ${n}` });
    const said = changeSentence([share(1), share(2)]);
    expect(said).toMatch(/^2 requests: /);
    expect(said).not.toContain("Site");
  });

  it("the agent's own summary is never the sentence", () => {
    const row = {
      ...STORED.update!,
      request: { ...STORED.update!.request, summary: "Fix a small typo" },
    };
    expect(changeSentence([row])).not.toContain("typo");
  });
});

it("French has every English key, with the same arguments", () => {
  expect(catalogProblems(changeCopy)).toEqual([]);
});
