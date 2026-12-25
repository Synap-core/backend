/**
 * The consent SAVES a v2 access (app permissions W3d): what it may store, and
 * that what it mints is exactly what it says.
 *
 * Proven EXHAUSTIVELY over a universe of 8 640 accesses (5 permissions, 6
 * read-space choices, 5 read-project choices, 3 write-space and 3
 * write-project choices) against one ceiling, with an oracle independent of
 * the code under test: the engine's own `permits`, asked about concrete
 * requests in every space and project of the universe.
 *  1. NEVER BEYOND: an access `appAccessBeyond` lets through mints grants
 *     that permit nothing the ceiling (asked ∩ the person's floor) does not,
 *     and put the app in no place, or role, the ceiling does not.
 *  2. THE DOCUMENT IS ITS GRANTS: what such an access says (read with no
 *     pod-wide filter) permits exactly what its grants permit, no phantom
 *     (pod knowledge 557a96de).
 *  3. NOT VACUOUS: the universe holds accesses that WOULD widen, and every one
 *     of them is refused.
 * Plus: the old pairs derived from v2 are never wider and are exact when
 * they say so; the short ask only adds permissions (Q4); the token narrowing
 * compares by meaning (review finding 4 of #1196) and never widens.
 */
import { describe, expect, it, vi } from "vitest";
import {
  addPermissionsToAccess,
  reconsentProposal,
  withoutDormantPermissions,
  appAccessBeyond,
  appAccessGivesAnything,
  ceilingScopes,
  clampAppAccess,
  compareAppScopes,
  NO_SPACE_ID,
  documentScopes,
  grantScopesForAccess,
  liftApprovedRequests,
  normalizeAppAccess,
  pairsOfAccess,
  pairsOfRequests,
  parseAppAccess,
  parsePermission,
  parsePlace,
  permits,
  sameAppAccess,
  scopesOfPairs,
  scopesWithinBound,
  type AppAccess,
  type AppAccessCeiling,
  type GrantRequest,
} from "./index.js";

type Scope = {
  permissions: string[];
  workspaceIds?: string[];
  projectIds?: string[];
};

const A = "space-a";
const B = "space-b";
const C = "space-c"; // the person may give nothing here
const P = "proj-p";
const Q = "proj-q";
const R = "proj-r"; // the person may give nothing here

const R_NOTE = "entity.note.read"; // pod-wide readable, declared pod-wide
const R_TASK = "entity.task.read"; // pod-wide readable, declared PER SPACE
const R_SKILL = "skill.read"; // declared pod-wide, but NOT a pod-wide read (track.read joined it on 2026-11-27)
const W_NOTE = "entity.note.create";
const W_UNASKED = "entity.task.create"; // never asked

const CEILING: AppAccessCeiling = {
  permissions: [R_NOTE, R_TASK, R_SKILL, W_NOTE],
  allSpacesReads: [R_NOTE, R_SKILL],
  read: { spaces: [A, B], projects: [P, Q] },
  write: { spaces: [A], projects: [P] },
};
/** "all" projects at the mint: the projects the person can see now. */
const ALL_PROJECTS = [P, Q];

/** Concrete requests (a pattern is not a request). */
const ASKED = [
  R_NOTE,
  R_TASK,
  R_SKILL,
  "entity.zz.read",
  "entity.read", // a record of unknown kind
  W_NOTE,
  W_UNASKED,
  "entity.note.update",
  "playbook.run",
];

function requestOf(
  permission: string,
  workspaceId: string | undefined,
  project: string | undefined
): GrantRequest {
  const segs = parsePermission(permission);
  const where = {
    workspaceId: workspaceId ?? null,
    projectIds: project ? [project] : null,
  };
  return segs.length === 3
    ? {
        subject: segs[0]!,
        qualifier: segs[1] === "*" ? null : segs[1]!,
        action: segs[2]!,
        ...where,
      }
    : { subject: segs[0]!, qualifier: null, action: segs[1]!, ...where };
}

/** What the engine (`permits`) answers, for every request of the universe. */
// The exhaustive universes are pure but CPU-bound (~5 s for the file alone
// on the devbox). Under a loaded CI shard one of them can pass the 5 s
// default (Full suite, run 44643201059: failed once, passed on the retry).
// They are deterministic, so a time limit is the only thing that can fail
// them by chance: give them room, and read each scope set's table once.
vi.setConfig({ testTimeout: 60_000 });
const TABLES = new Map<string, Set<string>>();

function permitsTable(scopes: readonly Scope[]): Set<string> {
  const key = JSON.stringify(scopes);
  const hit = TABLES.get(key);
  if (hit) return hit;
  const table = computePermitsTable(scopes);
  TABLES.set(key, table);
  return table;
}

function computePermitsTable(scopes: readonly Scope[]): Set<string> {
  const out = new Set<string>();
  for (const p of ASKED)
    for (const ws of [A, B, C, undefined])
      for (const pj of [undefined, P, Q, R])
        if (scopes.some((s) => permits(s, requestOf(p, ws, pj))))
          out.add(`${p}@${ws ?? "-"}/${pj ?? "-"}`);
  return out;
}

/** Where scopes put the app (the app place parse), as viewer or editor. */
function placement(scopes: readonly Scope[]): Map<string, string> {
  const roles = new Map<string, string>();
  for (const s of scopes) {
    const place = parsePlace(s, "app");
    const where =
      place.kind === "spaces" || place.kind === "projects"
        ? place.ids.map((id) => `${place.kind}:${id}`)
        : [place.kind];
    const writes = s.permissions.some(
      (p) => parsePermission(p).at(-1) !== "read"
    );
    for (const w of where)
      if (roles.get(w) !== "editor") roles.set(w, writes ? "editor" : "viewer");
  }
  return roles;
}

const subsetOf = (a: Set<string>, b: Set<string>) =>
  [...a].every((x) => b.has(x));

/** Every place of `a` is in `b` with at least its role. */
const placedWithin = (a: Map<string, string>, b: Map<string, string>) =>
  [...a].every(
    ([w, role]) => b.has(w) && (role === "viewer" || b.get(w) === "editor")
  );

function* subsets<T>(items: readonly T[]): Generator<T[]> {
  for (let mask = 0; mask < 1 << items.length; mask++)
    yield items.filter((_, i) => mask & (1 << i));
}

function* accessUniverse(
  perms: readonly string[] = [R_NOTE, R_TASK, R_SKILL, W_NOTE, W_UNASKED]
): Generator<AppAccess> {
  const readSpaces: Array<"all" | string[]> = [
    "all",
    [],
    [A],
    [B],
    [A, B],
    [C],
  ];
  const readProjects: Array<"all" | string[]> = ["all", [], [P], [Q], [R]];
  const writeSpaces = [[], [A], [B]];
  const writeProjects = [[], [P], [Q]];
  for (const permissions of subsets(perms))
    for (const rs of readSpaces)
      for (const rp of readProjects)
        for (const ws of writeSpaces)
          for (const wp of writeProjects)
            yield {
              version: 2,
              permissions,
              read: { spaces: rs, projects: rp },
              write: { spaces: ws, projects: wp },
            };
}

const mint = (access: AppAccess) =>
  grantScopesForAccess(access, { allProjects: ALL_PROJECTS });

describe("appAccessBeyond — a stored access never grants beyond asked ∩ floor (exhaustive)", () => {
  const ceilingTable = permitsTable(ceilingScopes(CEILING));
  const ceilingPlaces = placement(ceilingScopes(CEILING));
  const all = [...accessUniverse()];

  it("covers the whole universe", () => {
    expect(all.length).toBe(32 * 6 * 5 * 3 * 3);
  });

  it("every access it lets through permits only what the ceiling permits, and places the app within it", () => {
    let valid = 0;
    for (const access of all) {
      if (appAccessBeyond(access, CEILING).length > 0) continue;
      valid++;
      const grants = mint(access);
      const table = permitsTable(grants);
      if (!subsetOf(table, ceilingTable))
        throw new Error(
          `widens: ${JSON.stringify(access)} permits ${[...table].filter((x) => !ceilingTable.has(x)).join(", ")}`
        );
      if (!placedWithin(placement(grants), ceilingPlaces))
        throw new Error(`places beyond: ${JSON.stringify(access)}`);
    }
    expect(valid).toBeGreaterThan(500);
  });

  it("every access it lets through mints exactly what its document says (no phantom)", () => {
    for (const access of all) {
      if (appAccessBeyond(access, CEILING).length > 0) continue;
      const grants = permitsTable(mint(access));
      const doc = permitsTable(documentScopes(access, ALL_PROJECTS));
      if ([...doc].sort().join() !== [...grants].sort().join())
        throw new Error(
          `document ≠ grants: ${JSON.stringify(access)}: doc-only ${[...doc].filter((x) => !grants.has(x)).join(", ")}; grants-only ${[...grants].filter((x) => !doc.has(x)).join(", ")}`
        );
    }
  });

  it("is not vacuous: the universe holds accesses that would widen, and it refuses every one", () => {
    let widening = 0;
    for (const access of all) {
      const grants = mint(access);
      const widens =
        !subsetOf(permitsTable(grants), ceilingTable) ||
        !placedWithin(placement(grants), ceilingPlaces);
      const phantom =
        [...permitsTable(documentScopes(access, ALL_PROJECTS))]
          .sort()
          .join() !== [...permitsTable(grants)].sort().join();
      if (!widens && !phantom) continue;
      widening++;
      expect(appAccessBeyond(access, CEILING).length).toBeGreaterThan(0);
    }
    expect(widening).toBeGreaterThan(100);
  });

  it("names why, by rule", () => {
    const base: AppAccess = {
      version: 2,
      permissions: [R_NOTE],
      read: { spaces: [A], projects: [] },
      write: { spaces: [], projects: [] },
    };
    expect(appAccessBeyond(base, CEILING)).toEqual([]);
    expect(
      appAccessBeyond({ ...base, permissions: [W_UNASKED] }, CEILING)
    ).toEqual([
      { reason: "not-asked", permission: W_UNASKED, where: null, tier: null },
    ]);
    // Declared per space: never All spaces.
    expect(
      appAccessBeyond(
        {
          ...base,
          permissions: [R_TASK],
          read: { spaces: "all", projects: [] },
        },
        CEILING
      )
    ).toEqual([
      {
        reason: "not-all-spaces",
        permission: R_TASK,
        where: { kind: "pod" },
        tier: "read",
      },
    ]);
    // Declared pod-wide, but no pod-wide read (D1): never All spaces.
    expect(
      appAccessBeyond(
        {
          ...base,
          permissions: [R_SKILL],
          read: { spaces: "all", projects: [] },
        },
        CEILING
      ).map((b) => b.reason)
    ).toEqual(["not-all-spaces"]);
    expect(
      appAccessBeyond(
        { ...base, read: { spaces: [C], projects: [R] } },
        CEILING
      )
    ).toEqual([
      {
        reason: "not-offered",
        permission: null,
        where: { kind: "space", id: C },
        tier: "read",
      },
      {
        reason: "not-offered",
        permission: null,
        where: { kind: "project", id: R },
        tier: "read",
      },
    ]);
    // A space only read in is no write place.
    expect(
      appAccessBeyond(
        {
          ...base,
          permissions: [W_NOTE],
          write: { spaces: [B], projects: [Q] },
        },
        CEILING
      ).map((b) => [b.reason, b.tier, b.where])
    ).toEqual([
      ["not-offered", "write", { kind: "space", id: B }],
      ["not-offered", "write", { kind: "project", id: Q }],
    ]);
  });

  it("Q1: All spaces includes every project, and a reader in All spaces reads a project-only row", () => {
    const access: AppAccess = {
      version: 2,
      permissions: [R_NOTE],
      read: { spaces: "all", projects: "all" },
      write: { spaces: [], projects: [] },
    };
    expect(normalizeAppAccess(access).read.projects).toEqual([]);
    expect(appAccessBeyond(access, CEILING)).toEqual([]);
    const table = permitsTable(mint(access));
    expect(table.has(`${R_NOTE}@-/${P}`)).toBe(true);
    expect(table.has(`${R_NOTE}@${C}/-`)).toBe(true);
  });

  it('"all" projects is a live pin: every project minted now, never pod-wide', () => {
    const access: AppAccess = {
      version: 2,
      permissions: [R_TASK],
      read: { spaces: [], projects: "all" },
      write: { spaces: [], projects: [] },
    };
    expect(appAccessBeyond(access, CEILING)).toEqual([]);
    const later = grantScopesForAccess(access, { allProjects: [P, Q, R] });
    expect(later).toEqual([{ permissions: [R_TASK], projectIds: [P, Q, R] }]);
    const table = permitsTable(later);
    expect(table.has(`${R_TASK}@-/${R}`)).toBe(true); // a project made later
    expect(table.has(`${R_TASK}@${A}/-`)).toBe(false); // not pod-wide
    expect(table.has(`${R_TASK}@-/-`)).toBe(false);
    // Without the resolved list it mints nothing (fail closed).
    expect(grantScopesForAccess(access)).toEqual([]);
  });

  it("never mints a scope that mixes spaces and projects", () => {
    for (const access of all) {
      for (const s of mint(access))
        expect(
          Boolean(s.workspaceIds?.length) && Boolean(s.projectIds?.length)
        ).toBe(false);
    }
  });
});

describe("pairsOfAccess — the old pairs, for what still reads them", () => {
  it("are never wider than the access, and exact when they say so", () => {
    let exact = 0;
    for (const access of accessUniverse()) {
      if (appAccessBeyond(access, CEILING).length > 0) continue;
      const { pairs, exact: isExact } = pairsOfAccess(access);
      const fromPairs = scopesOfPairs(pairsOfRequests(pairs).pairs);
      const grants = mint(access);
      expect(subsetOf(permitsTable(fromPairs), permitsTable(grants))).toBe(
        true
      );
      if (!isExact) continue;
      exact++;
      expect([...permitsTable(fromPairs)].sort()).toEqual(
        [...permitsTable(grants)].sort()
      );
      // And the old pairs lift back to this very access (W2 readers agree).
      if (pairs.length > 0) {
        const lifted = liftApprovedRequests(pairs);
        expect("access" in lifted).toBe(true);
        if ("access" in lifted) {
          expect(
            [...permitsTable(grantScopesForAccess(lifted.access))].sort()
          ).toEqual([...permitsTable(grants)].sort());
        }
      }
    }
    expect(exact).toBeGreaterThan(50);
  });

  it("a project is never a pair: projects-only access has no pairs and is not exact", () => {
    expect(
      pairsOfAccess({
        version: 2,
        permissions: [R_NOTE, W_NOTE],
        read: { spaces: [], projects: [P] },
        write: { spaces: [], projects: [P] },
      })
    ).toEqual({ pairs: [], exact: false });
  });
});

describe("addPermissionsToAccess — the short ask only adds permissions (Q4)", () => {
  const reader: AppAccess = {
    version: 2,
    permissions: [R_NOTE],
    read: { spaces: [A], projects: [P] },
    write: { spaces: [], projects: [] },
  };

  it("adds a read where it already reads; the places do not change", () => {
    const out = addPermissionsToAccess(reader, [R_TASK]);
    expect(out).toEqual({
      access: { ...reader, permissions: [R_NOTE, R_TASK] },
    });
  });

  it("a first write with no write place needs the person's pick, and lands only there", () => {
    expect(addPermissionsToAccess(reader, [W_NOTE])).toEqual({
      needsWritePlace: true,
    });
    expect(
      addPermissionsToAccess(reader, [W_NOTE], { spaces: [], projects: [] })
    ).toEqual({ needsWritePlace: true });
    const out = addPermissionsToAccess(reader, [W_NOTE], {
      spaces: [A],
      projects: [],
    });
    expect(out).toEqual({
      access: {
        ...reader,
        permissions: [R_NOTE, W_NOTE],
        write: { spaces: [A], projects: [] },
      },
    });
  });

  it("a write place is refused when it is not the first write", () => {
    const writer: AppAccess = {
      ...reader,
      permissions: [R_NOTE, W_NOTE],
      write: { spaces: [A], projects: [] },
    };
    expect(
      addPermissionsToAccess(writer, ["entity.note.update"], {
        spaces: [A],
        projects: [],
      })
    ).toEqual({ writePlaceNotNeeded: true });
    expect(addPermissionsToAccess(writer, ["entity.note.update"])).toEqual({
      access: {
        ...writer,
        permissions: [R_NOTE, W_NOTE, "entity.note.update"],
      },
    });
  });

  it("a read with no read place has nowhere to hold", () => {
    const writer: AppAccess = {
      version: 2,
      permissions: [W_NOTE],
      read: { spaces: [], projects: [] },
      write: { spaces: [A], projects: [] },
    };
    expect(addPermissionsToAccess(writer, [R_NOTE])).toEqual({
      noReadPlace: [R_NOTE],
    });
  });

  it("what it adds stays within the ceiling when the added permission was asked and the place was given", () => {
    for (const access of accessUniverse()) {
      if (appAccessBeyond(access, CEILING).length > 0) continue;
      for (const p of CEILING.permissions) {
        const out = addPermissionsToAccess(access, [p]);
        if (!("access" in out)) continue;
        // Adding a per-space read to an All-spaces reader is refused later
        // by the ceiling, never minted silently.
        const beyond = appAccessBeyond(out.access, CEILING);
        if (beyond.length === 0) continue;
        expect(beyond.every((b) => b.reason === "not-all-spaces")).toBe(true);
      }
    }
  });
});

describe("clampAppAccess — a re-consent's pre-fill is always valid", () => {
  it("is within the ceiling for every access of the universe, and never adds a permission", () => {
    for (const access of accessUniverse()) {
      const clamped = clampAppAccess(access, CEILING);
      expect(appAccessBeyond(clamped, CEILING)).toEqual([]);
      expect(
        clamped.permissions.every((p) => access.permissions.includes(p))
      ).toBe(true);
    }
  });
});

describe("scopesWithinBound — a token narrowed by meaning (finding 4)", () => {
  const SCOPES: Scope[] = [
    { permissions: ["entity.read"], workspaceIds: [A] },
    { permissions: [R_NOTE], workspaceIds: [A, B] },
    { permissions: [R_NOTE], projectIds: [P] },
    { permissions: [W_NOTE, R_NOTE], workspaceIds: [A] },
    { permissions: [R_NOTE] },
  ];

  it("keeps entity.note.read in A beside a bound of entity.read in A (a literal key compare dropped it)", () => {
    expect(
      scopesWithinBound(
        [{ permissions: [R_NOTE], workspaceIds: [A] }],
        [{ permissions: ["entity.read"], workspaceIds: [A] }]
      )
    ).toEqual([{ permissions: [R_NOTE], workspaceIds: [A] }]);
  });

  it("splits what is only partly within: the piece in A stays, the piece in B goes", () => {
    expect(
      scopesWithinBound(
        [{ permissions: [R_NOTE], workspaceIds: [A, B] }],
        [{ permissions: [R_NOTE], workspaceIds: [A] }]
      )
    ).toEqual([{ permissions: [R_NOTE], workspaceIds: [A] }]);
  });

  it("a pod-wide read in the bound never makes a space read: the app is no member of A", () => {
    expect(
      scopesWithinBound(
        [{ permissions: [R_NOTE], workspaceIds: [A] }],
        [{ permissions: [R_NOTE] }]
      )
    ).toEqual([]);
  });

  it("is sound and complete on every pair of subsets (exhaustive)", () => {
    for (const candidates of subsets(SCOPES))
      for (const bound of subsets(SCOPES)) {
        const out = scopesWithinBound(candidates, bound);
        const t = permitsTable(out);
        // SOUND: never more than both sides.
        expect(subsetOf(t, permitsTable(candidates))).toBe(true);
        expect(subsetOf(t, permitsTable(bound))).toBe(true);
        expect(placedWithin(placement(out), placement(bound))).toBe(true);
        // COMPLETE at piece grain: one permission in one place, within the
        // bound by the oracle, is kept.
        for (const c of candidates)
          for (const permission of c.permissions) {
            const places = c.workspaceIds?.length
              ? c.workspaceIds.map((id) => ({ workspaceIds: [id] }))
              : c.projectIds?.length
                ? c.projectIds.map((id) => ({ projectIds: [id] }))
                : [{}];
            for (const place of places) {
              const piece = [{ permissions: [permission], ...place }];
              if (
                subsetOf(permitsTable(piece), permitsTable(bound)) &&
                placedWithin(placement(piece), placement(bound))
              )
                expect(subsetOf(permitsTable(piece), t)).toBe(true);
            }
          }
      }
  });
});

describe("normalizeAppAccess / parseAppAccess / appAccessGivesAnything", () => {
  it("All spaces stores no project list; ids and permissions once", () => {
    const parsed = parseAppAccess({
      version: 2,
      permissions: [R_NOTE, R_NOTE],
      read: { spaces: "all", projects: [P] },
      write: { spaces: [A, A], projects: [] },
    });
    expect(parsed).toEqual({
      version: 2,
      permissions: [R_NOTE],
      read: { spaces: "all", projects: [] },
      write: { spaces: [A], projects: [] },
    });
    expect(
      sameAppAccess(parsed!, {
        version: 2,
        permissions: [R_NOTE],
        read: { spaces: "all", projects: "all" },
        write: { spaces: [A], projects: [] },
      })
    ).toBe(true);
  });

  it("gives anything only with a permission in a place of its tier", () => {
    const none: AppAccess = {
      version: 2,
      permissions: [W_NOTE],
      read: { spaces: [A], projects: [] },
      write: { spaces: [], projects: [] },
    };
    expect(appAccessGivesAnything(none)).toBe(false);
    expect(
      appAccessGivesAnything({ ...none, write: { spaces: [], projects: [P] } })
    ).toBe(true);
    expect(
      appAccessGivesAnything({
        ...none,
        permissions: [R_NOTE],
        read: { spaces: [], projects: "all" },
      })
    ).toBe(true);
  });
});

describe("appAccessBeyond — ceiling variants (review of #1197)", () => {
  const variants: Array<[string, AppAccessCeiling, string[]]> = [
    [
      "an empty floor (no space, no project to give)",
      {
        ...CEILING,
        read: { spaces: [], projects: [] },
        write: { spaces: [], projects: [] },
      },
      [R_NOTE, R_TASK, W_NOTE, W_UNASKED],
    ],
    [
      "no projects at all (all projects mints nothing)",
      {
        ...CEILING,
        read: { spaces: [A, B], projects: [] },
        write: { spaces: [A], projects: [] },
      },
      [R_NOTE, R_TASK, W_NOTE, W_UNASKED],
    ],
    [
      "wildcards asked: *, entity.*.read, entity.read declared pod-wide",
      {
        permissions: ["*", "entity.*.read", "entity.read"],
        allSpacesReads: ["entity.*.read", "entity.read"],
        read: { spaces: [A, B], projects: [P, Q] },
        write: { spaces: [A], projects: [P] },
      },
      ["*", "entity.*.read", "entity.read", W_UNASKED],
    ],
  ];
  it.each(variants)(
    "%s: never beyond, no phantom",
    (_label, ceiling, perms) => {
      const allProjects = [...ceiling.read.projects];
      const mintIt = (a: AppAccess) => grantScopesForAccess(a, { allProjects });
      const ceilingTable = permitsTable(ceilingScopes(ceiling));
      const ceilingPlaces = placement(ceilingScopes(ceiling));
      let valid = 0;
      for (const access of accessUniverse(perms)) {
        if (appAccessBeyond(access, ceiling).length > 0) continue;
        valid++;
        const grants = mintIt(access);
        const table = permitsTable(grants);
        if (
          !subsetOf(table, ceilingTable) ||
          !placedWithin(placement(grants), ceilingPlaces)
        )
          throw new Error(`widens: ${JSON.stringify(access)}`);
        const doc = permitsTable(documentScopes(access, allProjects));
        if ([...doc].sort().join() !== [...table].sort().join())
          throw new Error(`phantom: ${JSON.stringify(access)}`);
      }
      expect(valid).toBeGreaterThan(0);
    }
  );
});

describe("withoutDormantPermissions — Q4 never switches on a stored dormant write", () => {
  it("a write stored with no write place is dropped, and a first write place switches on only what the ask adds", () => {
    const dormant: AppAccess = {
      version: 2,
      permissions: [R_NOTE, W_NOTE],
      read: { spaces: [A], projects: [] },
      write: { spaces: [], projects: [] },
    };
    expect(withoutDormantPermissions(dormant).permissions).toEqual([R_NOTE]);
    expect(
      addPermissionsToAccess(dormant, ["entity.note.update"], {
        spaces: [A],
        projects: [],
      })
    ).toEqual({
      access: {
        ...dormant,
        permissions: [R_NOTE, "entity.note.update"],
        write: { spaces: [A], projects: [] },
      },
    });
  });
});

describe("reconsentProposal — a re-consent pre-fill is never wider than the old pairs (exhaustive)", () => {
  const universe = [R_NOTE, R_TASK, W_NOTE].flatMap((permission) =>
    [A, B, null].map((workspaceId) => ({ permission, workspaceId }))
  );
  it("on every subset, with and without the ceiling", () => {
    let nonEmpty = 0;
    for (const rows of subsets(universe)) {
      const { pairs } = pairsOfRequests(rows);
      const before = scopesOfPairs(pairs);
      for (const ceiling of [null, CEILING]) {
        const proposed = reconsentProposal(pairs, ceiling);
        if (proposed.permissions.length > 0) nonEmpty++;
        const after = grantScopesForAccess(proposed);
        if (!subsetOf(permitsTable(after), permitsTable(before)))
          throw new Error(`widens: ${JSON.stringify(rows)}`);
        expect(placedWithin(placement(after), placement(before))).toBe(true);
        if (ceiling) expect(appAccessBeyond(proposed, ceiling)).toEqual([]);
      }
    }
    expect(nonEmpty).toBeGreaterThan(100);
  });

  it("keeps what the pairs hold exactly; drops what one place does not hold", () => {
    expect(
      reconsentProposal(
        pairsOfRequests([
          { permission: R_NOTE, workspaceId: A },
          { permission: R_NOTE, workspaceId: B },
        ]).pairs
      )
    ).toEqual({
      version: 2,
      permissions: [R_NOTE],
      read: { spaces: [A, B], projects: [] },
      write: { spaces: [], projects: [] },
    });
    // Notes in A and tasks in B: neither in both, so neither is pre-filled.
    expect(
      reconsentProposal(
        pairsOfRequests([
          { permission: R_NOTE, workspaceId: A },
          { permission: R_TASK, workspaceId: B },
        ]).pairs
      ).permissions
    ).toEqual([]);
  });
});

describe("pinned reads — All spaces keeps a read with no pod-wide form in the app's declared spaces (founder, 4 Dec 2026, option 3)", () => {
  // A is declared (made from one of the app's templates) and readable; B is
  // readable but not declared; C is declared but the person may not read it.
  const DECLARED: AppAccessCeiling = { ...CEILING, pinnedReadSpaces: [A, C] };
  const R_UNASKED = "entity.zz.read";
  /**
   * The oracle, independent of the code under test: under All spaces the
   * app may read the reads it declared pod-wide (and that are pod-wide
   * reads) everywhere, any read it asked only in the declared spaces the
   * person may read (A), and write where the ceiling lets it.
   */
  const pinnedOracle: Scope[] = [
    { permissions: [R_NOTE] },
    { permissions: [R_NOTE, R_TASK, R_SKILL], workspaceIds: [A] },
    { permissions: [W_NOTE], workspaceIds: [A] },
    { permissions: [W_NOTE], projectIds: [P] },
  ];
  const oracleTable = permitsTable(pinnedOracle);
  const oraclePlaces = placement(pinnedOracle);

  function* pinnedUniverse(): Generator<AppAccess> {
    const pinnedSpaces = [[], [A], [B], [A, B], [C], [A, C]];
    for (const permissions of subsets([R_NOTE, R_TASK, R_SKILL, W_NOTE]))
      for (const pinned of subsets([
        R_NOTE,
        R_TASK,
        R_SKILL,
        R_UNASKED,
        W_NOTE,
      ]))
        for (const spaces of pinnedSpaces)
          for (const ws of [[], [A], [B]])
            yield {
              version: 2,
              permissions,
              read: {
                spaces: "all",
                projects: [],
                pinned: { permissions: pinned, spaces },
              },
              write: { spaces: ws, projects: [] },
            };
  }
  const universe = [...pinnedUniverse()];

  it("covers the whole pinned universe", () => {
    expect(universe.length).toBe(16 * 32 * 6 * 3);
  });

  it("every access it lets through reads a pinned read only in a declared space the person may read, nothing wider (exhaustive)", () => {
    let valid = 0;
    let pinnedValid = 0;
    for (const access of universe) {
      if (appAccessBeyond(access, DECLARED).length > 0) continue;
      valid++;
      if (normalizeAppAccess(access).read.pinned) pinnedValid++;
      const grants = mint(access);
      const table = permitsTable(grants);
      if (!subsetOf(table, oracleTable))
        throw new Error(
          `widens: ${JSON.stringify(access)} permits ${[...table].filter((x) => !oracleTable.has(x)).join(", ")}`
        );
      if (!placedWithin(placement(grants), oraclePlaces))
        throw new Error(`places beyond: ${JSON.stringify(access)}`);
      const doc = permitsTable(documentScopes(access, ALL_PROJECTS));
      if ([...doc].sort().join() !== [...table].sort().join())
        throw new Error(`document ≠ grants: ${JSON.stringify(access)}`);
    }
    expect(valid).toBeGreaterThan(100);
    expect(pinnedValid).toBeGreaterThan(50);
  });

  it("is not vacuous: every pinned access that would widen is refused", () => {
    let widening = 0;
    for (const access of universe) {
      const grants = mint(access);
      if (
        subsetOf(permitsTable(grants), oracleTable) &&
        placedWithin(placement(grants), oraclePlaces)
      )
        continue;
      widening++;
      expect(appAccessBeyond(access, DECLARED).length).toBeGreaterThan(0);
    }
    expect(widening).toBeGreaterThan(1000);
  });

  it("mints the exact rows: pod-wide reads pod-wide, pinned reads only in their declared space, writes where chosen", () => {
    const access: AppAccess = {
      version: 2,
      permissions: [R_NOTE, W_NOTE],
      read: {
        spaces: "all",
        projects: [],
        pinned: { permissions: [R_SKILL, R_TASK], spaces: [A] },
      },
      write: { spaces: [A], projects: [] },
    };
    expect(appAccessBeyond(access, DECLARED)).toEqual([]);
    expect(mint(access)).toEqual([
      { permissions: [R_NOTE] },
      { permissions: [R_SKILL, R_TASK], workspaceIds: [A] },
      { permissions: [W_NOTE], workspaceIds: [A] },
    ]);
    const table = permitsTable(mint(access));
    expect(table.has(`${R_SKILL}@${A}/-`)).toBe(true);
    expect(table.has(`${R_SKILL}@${B}/-`)).toBe(false);
    expect(table.has(`${R_TASK}@${B}/-`)).toBe(false); // never pod-wide
    expect(table.has(`${R_TASK}@-/${P}`)).toBe(false); // never a project
    expect(pairsOfAccess(access)).toEqual({
      pairs: [
        { permission: R_NOTE, workspaceId: null },
        { permission: W_NOTE, workspaceId: A },
        { permission: R_SKILL, workspaceId: A },
        { permission: R_TASK, workspaceId: A },
      ],
      // Pinned pairs never lift back to this access: a short ask adds
      // through v2.
      exact: false,
    });
  });

  it("names why: a space the app did not declare, one the person may not read, a read it never asked", () => {
    const at = (spaces: string[], permissions = [R_SKILL]): AppAccess => ({
      version: 2,
      permissions: [R_NOTE],
      read: { spaces: "all", projects: [], pinned: { permissions, spaces } },
      write: { spaces: [], projects: [] },
    });
    expect(appAccessBeyond(at([A]), DECLARED)).toEqual([]);
    expect(appAccessBeyond(at([B]), DECLARED)).toEqual([
      {
        reason: "not-declared-space",
        permission: null,
        where: { kind: "space", id: B },
        tier: "read",
      },
    ]);
    expect(appAccessBeyond(at([C]), DECLARED).map((b) => b.reason)).toEqual([
      "not-declared-space",
    ]);
    expect(
      appAccessBeyond(at([A], [R_UNASKED]), DECLARED).map((b) => b.reason)
    ).toEqual(["not-asked"]);
    // A ceiling with no declared space pins nothing (fail closed).
    expect(appAccessBeyond(at([A]), CEILING).map((b) => b.reason)).toEqual([
      "not-declared-space",
    ]);
  });

  it("holds only under All spaces, never for a write, never twice; a stored one parses back whole or not at all", () => {
    const picked = normalizeAppAccess({
      version: 2,
      permissions: [R_NOTE],
      read: {
        spaces: [A],
        projects: [],
        pinned: { permissions: [R_SKILL], spaces: [B] },
      },
      write: { spaces: [], projects: [] },
    });
    expect(picked.read.pinned).toBeUndefined();
    expect(grantScopesForAccess(picked)).toEqual([
      { permissions: [R_NOTE], workspaceIds: [A] },
    ]);
    const all = normalizeAppAccess({
      version: 2,
      permissions: [R_NOTE],
      read: {
        spaces: "all",
        projects: [],
        pinned: { permissions: [R_NOTE, W_NOTE, R_SKILL], spaces: [A, A] },
      },
      write: { spaces: [], projects: [] },
    });
    expect(all.read.pinned).toEqual({ permissions: [R_SKILL], spaces: [A] });
    expect(parseAppAccess(JSON.parse(JSON.stringify(all)))).toEqual(all);
    expect(
      parseAppAccess({
        ...all,
        read: {
          ...all.read,
          pinned: { permissions: [R_SKILL], spaces: "all" },
        },
      })
    ).toBeNull();
    expect(
      parseAppAccess({ ...all, read: { ...all.read, pinned: [R_SKILL] } })
    ).toBeNull();
    // An access with no pinned read reads exactly as before (no key).
    expect(
      "pinned" in
        normalizeAppAccess({
          version: 2,
          permissions: [R_NOTE],
          read: { spaces: "all", projects: [] },
          write: { spaces: [], projects: [] },
        }).read
    ).toBe(false);
    expect(
      appAccessGivesAnything({
        version: 2,
        permissions: [],
        read: {
          spaces: "all",
          projects: [],
          pinned: { permissions: [R_SKILL], spaces: [A] },
        },
        write: { spaces: [], projects: [] },
      })
    ).toBe(true);
  });

  it("a re-consent pre-fill keeps a pinned read only within the ceiling", () => {
    const access: AppAccess = {
      version: 2,
      permissions: [R_NOTE],
      read: {
        spaces: "all",
        projects: [],
        pinned: { permissions: [R_SKILL, R_UNASKED], spaces: [A, B] },
      },
      write: { spaces: [], projects: [] },
    };
    expect(clampAppAccess(access, DECLARED).read.pinned).toEqual({
      permissions: [R_SKILL],
      spaces: [A],
    });
    expect(clampAppAccess(access, CEILING).read.pinned).toBeUndefined();
  });
});

// The pod place (decision 097415a5): rule 5 of the ceiling, and every
// derived form (pairs, pre-fill, short ask, clamp, token narrowing) keeps it
// exact or drops it, never widens it.
describe("the pod place — what the consent may store", () => {
  const MAKE_VIEW = "view.create";
  const EDIT_VIEW = "view.update_content";
  const MAKE_PERSON = "entity.person.create";
  const DELETE_VIEW = "view.delete";
  const READ_VIEW = "view.read";
  const PP_CEILING: AppAccessCeiling = {
    permissions: [
      R_NOTE,
      MAKE_VIEW,
      EDIT_VIEW,
      MAKE_PERSON,
      DELETE_VIEW,
      READ_VIEW,
    ],
    allSpacesReads: [R_NOTE, READ_VIEW],
    read: { spaces: [A, B], projects: [] },
    write: { spaces: [A], projects: [] },
    // EDIT_VIEW is asked but NOT declared at the pod place; DELETE_VIEW and
    // READ_VIEW are "declared" but are no pod-place write (the list wins).
    podPlaceWrites: [MAKE_VIEW, MAKE_PERSON, DELETE_VIEW, READ_VIEW],
  };
  const at = (...podPlace: string[]): AppAccess => ({
    version: 2,
    permissions: [R_NOTE, MAKE_VIEW],
    read: { spaces: "all", projects: [] },
    write: { spaces: [A], projects: [], podPlace },
  });
  const reasons = (access: AppAccess, ceiling = PP_CEILING) =>
    appAccessBeyond(access, ceiling).map((b) => `${b.reason}:${b.permission}`);

  it("a declared pod-place write passes", () => {
    expect(reasons(at(MAKE_VIEW, MAKE_PERSON))).toEqual([]);
  });

  it("refuses an undeclared write, a read, a delete and an unasked write at the pod place", () => {
    expect(reasons(at(EDIT_VIEW))).toEqual([`not-pod-place:${EDIT_VIEW}`]);
    expect(reasons(at(READ_VIEW))).toEqual([`not-pod-place:${READ_VIEW}`]);
    expect(reasons(at(DELETE_VIEW))).toEqual([`not-pod-place:${DELETE_VIEW}`]);
    expect(reasons(at("document.create"))).toEqual([
      "not-asked:document.create",
    ]);
    const [b] = appAccessBeyond(at(EDIT_VIEW), PP_CEILING);
    expect(b).toEqual({
      reason: "not-pod-place",
      permission: EDIT_VIEW,
      where: { kind: "podPlace" },
      tier: "write",
    });
  });

  // Rules out: the pod place given by a person who may not give it (the api
  // passes no podPlaceWrites for a member who is not the owner).
  it("with no pod place in the ceiling, every pod-place write is refused", () => {
    const { podPlaceWrites: _none, ...noPodPlace } = PP_CEILING;
    expect(reasons(at(MAKE_VIEW), noPodPlace)).toEqual([
      `not-pod-place:${MAKE_VIEW}`,
    ]);
  });

  it("never beyond the ceiling's scopes, and the document is its grants (no phantom)", () => {
    const access = at(MAKE_VIEW, MAKE_PERSON);
    const grants = grantScopesForAccess(access);
    expect(compareAppScopes(ceilingScopes(PP_CEILING), grants).widens).toEqual(
      []
    );
    const both = compareAppScopes(grants, documentScopes(access));
    expect(both).toEqual({ widens: [], narrows: [] });
    expect(ceilingScopes(PP_CEILING)).toContainEqual({
      permissions: [MAKE_VIEW, MAKE_PERSON],
      workspaceIds: [NO_SPACE_ID],
    });
  });

  it("gives something with only the pod place", () => {
    expect(
      appAccessGivesAnything({
        version: 2,
        permissions: [],
        read: { spaces: [], projects: [] },
        write: { spaces: [], projects: [], podPlace: [MAKE_VIEW] },
      })
    ).toBe(true);
  });

  it("the old pairs carry it as scope podPlace, exactly, and lift back to the same access", () => {
    const access = at(MAKE_VIEW, MAKE_PERSON);
    const { pairs, exact } = pairsOfAccess(access);
    expect(exact).toBe(true);
    expect(pairs.filter((p) => p.scope === "podPlace")).toEqual([
      { permission: MAKE_VIEW, workspaceId: null, scope: "podPlace" },
      { permission: MAKE_PERSON, workspaceId: null, scope: "podPlace" },
    ]);
    const lifted = liftApprovedRequests(
      pairs.map((p) =>
        p.workspaceId === null && p.scope === undefined
          ? { ...p, scope: "pod" as const }
          : p
      )
    );
    expect("access" in lifted, JSON.stringify(lifted)).toBe(true);
    if ("access" in lifted)
      expect(sameAppAccess(lifted.access, access)).toBe(true);
  });

  it("a re-consent pre-fill keeps the pod-place writes, clamped to the ceiling", () => {
    const pairs = pairsOfRequests([
      { permission: R_NOTE, workspaceId: null, scope: "pod" },
      { permission: MAKE_VIEW, workspaceId: null, scope: "podPlace" },
      { permission: MAKE_PERSON, workspaceId: null, scope: "podPlace" },
    ]).pairs;
    expect(reconsentProposal(pairs).write.podPlace).toEqual([
      MAKE_VIEW,
      MAKE_PERSON,
    ]);
    // A pod-place write alone never lands in `permissions` (no space holds it).
    expect(reconsentProposal(pairs).permissions).toEqual([R_NOTE]);
    const narrower = { ...PP_CEILING, podPlaceWrites: [MAKE_VIEW] };
    expect(reconsentProposal(pairs, narrower).write.podPlace).toEqual([
      MAKE_VIEW,
    ]);
  });

  it("clamp drops what the ceiling does not offer at the pod place", () => {
    const clamped = clampAppAccess(at(MAKE_VIEW, MAKE_PERSON, EDIT_VIEW), {
      ...PP_CEILING,
      podPlaceWrites: [MAKE_PERSON],
    });
    expect(clamped.write.podPlace).toEqual([MAKE_PERSON]);
    const { podPlaceWrites: _none, ...noPodPlace } = PP_CEILING;
    expect(clampAppAccess(at(MAKE_VIEW), noPodPlace).write.podPlace).toBe(
      undefined
    );
  });

  // Rules out: the short ask widening the pod place (only the full consent
  // adds it, this round).
  it("the short ask: an added write never joins the pod place, and the pod place stays", () => {
    const base = at(MAKE_VIEW);
    const added = addPermissionsToAccess(base, [EDIT_VIEW]);
    expect("access" in added).toBe(true);
    if ("access" in added) {
      expect(added.access.write.podPlace).toEqual([MAKE_VIEW]);
      expect(added.access.permissions).toContain(EDIT_VIEW);
    }
    // An app whose only write place is the pod place picks a write place for
    // a new write: the pod place is no write place for it.
    const onlyPod: AppAccess = {
      version: 2,
      permissions: [R_NOTE],
      read: { spaces: "all", projects: [] },
      write: { spaces: [], projects: [], podPlace: [MAKE_VIEW] },
    };
    expect(addPermissionsToAccess(onlyPod, [EDIT_VIEW])).toEqual({
      needsWritePlace: true,
    });
    const picked = addPermissionsToAccess(onlyPod, [EDIT_VIEW], {
      spaces: [A],
      projects: [],
    });
    expect("access" in picked).toBe(true);
    if ("access" in picked)
      expect(picked.access.write).toEqual({
        spaces: [A],
        projects: [],
        podPlace: [MAKE_VIEW],
      });
  });

  // Rules out: a token refresh dropping the pod place (no probe at no space)
  // or keeping it beyond the bound.
  it("token narrowing keeps a pod-place scope within the bound, and drops it beyond", () => {
    const access = at(MAKE_VIEW, MAKE_PERSON);
    const minted = grantScopesForAccess(access);
    expect(scopesWithinBound(minted, minted)).toEqual(minted);
    const pod = { permissions: [MAKE_VIEW], workspaceIds: [NO_SPACE_ID] };
    expect(
      scopesWithinBound(
        [pod],
        [{ permissions: [MAKE_VIEW], workspaceIds: [A] }]
      )
    ).toEqual([]);
    expect(scopesWithinBound([pod], [{ permissions: [R_NOTE] }])).toEqual([]);
    // CONTROL: the bound narrower at the pod place keeps only that piece.
    expect(
      scopesWithinBound(
        [
          {
            permissions: [MAKE_VIEW, MAKE_PERSON],
            workspaceIds: [NO_SPACE_ID],
          },
        ],
        [pod]
      )
    ).toEqual([pod]);
  });
});
