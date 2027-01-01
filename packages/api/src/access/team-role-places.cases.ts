/**
 * WHICH ROLE ANSWERS for a record, for somebody who holds roles in several
 * places: ONE table, read by the test of what they read and by the test of what
 * they change (`team-role-places.pglite.test.ts`), so the two never disagree.
 *
 * The role in the record's space answers, else the one at the pod, and each
 * role on a project it is filed in limits it further, never less. A
 * role that does not name records sets no limit on them, in its own place.
 */

/** `tasks`: names records, tasks only. `documents`: names no record. */
export const PLACE_ROLES = {
  tasks: ["entity.task.read", "entity.task.update"],
  documents: ["document.read", "document.update"],
  /** Tasks, to read: on Viewer's base. */
  readers: ["entity.task.read"],
  /** Deals only. */
  deals: ["entity.deal.read", "entity.deal.update"],
  /** Names sessions, and neither reads nor changes one. */
  noSessions: ["session.create"],
  /** Names documents and views, and neither reads nor changes one. */
  noPages: ["document.create", "view.create"],
  /** Changes deals, documents, views and sessions, and reads none of them. */
  unread: [
    "entity.task.read",
    "entity.deal.update",
    "entity.deal.delete",
    "document.update",
    "view.update",
    "session.update",
  ],
  /** Names every kind of row, and changes none. */
  nothing: [
    "entity.*.read",
    "facet.read",
    "document.read",
    "view.read",
    "session.read",
    "automation.read",
    "playbook.read",
    "project.read",
  ],
  /** Tasks only, on Admin's base. */
  leads: ["entity.task.read", "entity.task.update", "document.delete"],
} as const;

/**
 * A role made for people, a default member role, the owner's seat, a project's
 * guest, or the pod admin's seat copied into a space (`copied`).
 */
export type PlaceRole =
  | keyof typeof PLACE_ROLES
  | "default"
  | "admin"
  | "viewer"
  | "owner"
  | "guest"
  | "copied";

/** P, Q and R sit in space A (P runs through B too); N in no space. */
type Project = "P" | "Q" | "R" | "N";
type Space = "A" | "B" | null;

export interface PlaceCase {
  name: string;
  seats: Partial<Record<"pod" | "A" | "B" | "P" | "Q" | "N", PlaceRole>>;
  /** Kind, space (null: in none), and the projects it is filed in. */
  record: {
    kind: "task" | "deal" | "session" | "document" | "view";
    space: Space;
    filed: Project[];
    /** In no space, homed in this one. */
    home?: "A" | "B";
    /** Wears a role stamped in this space. */
    wearsIn?: "A" | "B";
    /** Wears a pod-wide role given to this space. */
    sharedWith?: "A" | "B";
  };
  /** The default Viewer row, as an owner edited it (what a guest holds). */
  viewer?: readonly string[];
  allowed: boolean;
}

const deal = (space: Space, ...filed: Project[]): PlaceCase["record"] => ({
  kind: "deal",
  space,
  filed,
});
const task = (space: Space, ...filed: Project[]): PlaceCase["record"] => ({
  kind: "task",
  space,
  filed,
});
const session = (space: Space, ...filed: Project[]): PlaceCase["record"] => ({
  kind: "session",
  space,
  filed,
});
const page = (
  kind: "document" | "view",
  space: Space,
  ...filed: Project[]
): PlaceCase["record"] => ({ kind, space, filed });
const when = (
  seats: PlaceCase["seats"],
  rows: Array<[string, PlaceCase["record"], boolean]>
): PlaceCase[] =>
  rows.map(([name, record, allowed]) => ({ name, seats, record, allowed }));

export const PLACE_CASES: readonly PlaceCase[] = [
  ...when({ A: "tasks", B: "documents" }, [
    ["limited in A: a task there", task("A"), true],
    ["limited in A: not a deal there", deal("A"), false],
    ["a role in B that names no record: a deal there", deal("B"), true],
  ]),
  ...when({ A: "documents", B: "tasks" }, [
    ["the other way round: a deal in A", deal("A"), true],
    ["the other way round: not a deal in B", deal("B"), false],
  ]),
  ...when({ pod: "tasks", A: "documents" }, [
    ["limited at the pod, not in A: a deal in A", deal("A"), true],
    ["no seat in B: the pod's role answers", deal("B"), false],
    ["in no space: the pod's role answers", deal(null), false],
    ["in no space: a task", task(null), true],
  ]),
  ...when({ pod: "documents", A: "tasks" }, [
    ["limited in A, not at the pod: not a deal in A", deal("A"), false],
    ["limited in A, not at the pod: a deal in B", deal("B"), true],
    ["limited in A, not at the pod: a deal in no space", deal(null), true],
  ]),
  ...when({ A: "default", B: "tasks" }, [
    ["a default seat in A sets no limit there", deal("A"), true],
    ["and takes none from B", deal("B"), false],
  ]),
  ...when({ A: "default", P: "tasks", Q: "documents" }, [
    ["filed in no project: the space answers", deal("A"), true],
    ["filed in P: P's role answers", deal("A", "P"), false],
    ["filed in Q: Q's role sets no limit", deal("A", "Q"), true],
    ["filed in both: each must allow it", deal("A", "P", "Q"), false],
    ["filed in both: a task passes both", task("A", "P", "Q"), true],
  ]),
  ...when({ A: "tasks", P: "documents" }, [
    [
      "filed in P, whose role names no record: A still answers",
      deal("A", "P"),
      false,
    ],
  ]),
  ...when({ A: "tasks", P: "documents" }, [
    [
      "filed in P and in R, no seat in R: the space answers for R",
      deal("A", "P", "R"),
      false,
    ],
    ["filed in R alone: the space answers", deal("A", "R"), false],
  ]),
  ...when({ A: "tasks", P: "default" }, [
    ["a default seat on P lifts nothing", deal("A", "P"), false],
  ]),
  ...when({ A: "tasks", P: "default" }, [
    ["and lifts nothing for a deal filed nowhere", deal("A"), false],
  ]),
  ...when({ A: "tasks", B: "default" }, [
    [
      "a role worn in B changes nothing for a deal of A",
      { ...deal("A"), wearsIn: "B" },
      false,
    ],
    ["nor for a task of A", { ...task("A"), wearsIn: "B" }, true],
  ]),
  ...when({ pod: "tasks", B: "default" }, [
    [
      "in no space, with a role given to B: the pod's role answers",
      { ...deal(null), sharedWith: "B" },
      false,
    ],
  ]),
  ...when({ B: "tasks" }, [
    [
      // The rule: a pod seat that chose no role leaves a record in no space to
      // the narrowest of the roles chosen on their space seats (B: tasks).
      "in no space, with a role given to B, no pod seat: B's role limits it",
      { ...deal(null), sharedWith: "B" },
      false,
    ],
  ]),
  ...when({ pod: "leads", A: "copied" }, [
    ["a copied admin seat is the pod's role: not a deal", deal("A"), false],
    ["a copied admin seat is the pod's role: a task", task("A"), true],
  ]),
  ...when({ A: "default", P: "tasks", Q: "deals" }, [
    ["two projects, two limits: not a deal", deal("A", "P", "Q"), false],
    ["two projects, two limits: nor a task", task("A", "P", "Q"), false],
    ["a deal filed in Q alone", deal("A", "Q"), true],
    ["a task filed in Q alone", task("A", "Q"), false],
  ]),
  ...when({ B: "tasks", P: "guest" }, [
    ["a guest of P, seated in B: B answers for a deal", deal("B", "P"), false],
    ["a guest of P, seated in B: B answers for a task", task("B", "P"), true],
    ["a guest of P, no seat in A: nothing limits it", deal("A", "P"), true],
  ]),
  ...when({ B: "tasks", N: "guest" }, [
    ["a guest of a project in no space: B answers", deal("B", "N"), false],
  ]),
  ...when({ pod: "tasks", P: "guest" }, [
    ["a guest with a pod seat: the pod answers", deal("A", "P"), false],
  ]),
  ...when({ P: "guest" }, [["a guest and nothing else", deal("A", "P"), true]]),
  ...when({ P: "guest" }, [
    ["a guest on an edited row: not a deal", deal("A", "P"), false],
    ["a guest on an edited row: a task", task("A", "P"), true],
  ]).map((c) => ({ ...c, viewer: PLACE_ROLES.tasks })),
  ...when({ A: "default", P: "guest" }, [
    ["the edited row says nothing to a member of A", deal("A", "P"), true],
  ]).map((c) => ({ ...c, viewer: PLACE_ROLES.tasks })),
  ...when({ A: "default", P: "noSessions" }, [
    ["a session in no project is not P's to answer", session("A"), true],
    // The rule: no pod role chosen, so a record in no space follows the
    // narrowest of the roles chosen on their other seats, a project's included
    // (P: noSessions names sessions and reads none).
    [
      "one in no space and no project: P's role limits it too",
      session(null),
      false,
    ],
    ["a session of P", session("A", "P"), false],
    ["a session of Q, no seat there", session("A", "Q"), true],
  ]),
  ...when({ A: "noSessions", B: "default" }, [
    ["a session of A", session("A"), false],
    ["a session of A, its project's space or not", session("A", "P"), false],
    ["a session of B", session("B"), true],
  ]),
  ...when({ A: "tasks", B: "default" }, [
    ["homed in A: A answers for a deal", { ...deal(null), home: "A" }, false],
    ["homed in A: A answers for a task", { ...task(null), home: "A" }, true],
    ["homed in B: B answers", { ...deal(null), home: "B" }, true],
    [
      "homed in A, with a role given to B: A answers",
      { ...deal(null), home: "A", sharedWith: "B" },
      false,
    ],
  ]),
  ...when({ pod: "tasks", A: "documents" }, [
    ["homed in A: before the pod's role", { ...deal(null), home: "A" }, true],
    [
      "homed in B, no seat there: the pod's role",
      { ...deal(null), home: "B" },
      false,
    ],
  ]),
  ...when({ A: "tasks", P: "guest" }, [
    [
      "homed in A and filed in P, a guest there: A answers",
      { ...deal(null, "P"), home: "A" },
      false,
    ],
  ]),
  ...when({ A: "noSessions", B: "default" }, [
    [
      // The rule: no pod role chosen, so a record in no space follows the
      // narrowest of the roles chosen on their space seats (A: noSessions).
      "a session in no space, its project in A and B: no pod role chosen, A's role limits it",
      session(null, "P"),
      false,
    ],
  ]),
  ...when({ pod: "noSessions", A: "default", B: "default" }, [
    [
      "a session in no space, its project in A and B: the pod answers, not them",
      session(null, "P"),
      false,
    ],
  ]),
  ...when({ A: "unread", B: "default" }, [
    ["a deal it may change and not read", deal("A"), false],
    ["a document it may change and not read", page("document", "A"), false],
    ["a view it may change and not read", page("view", "A"), false],
    ["a session it may change and not read", session("A"), false],
  ]),
  ...when({ A: "default", P: "unread" }, [
    ["the same on a project: a deal", deal("A", "P"), false],
    ["the same on a project: a session", session("A", "P"), false],
  ]),
  ...when({ A: "noPages", B: "default" }, [
    ["a document of A, limited there", page("document", "A"), false],
    ["a document of B", page("document", "B"), true],
    ["a view of A, limited there", page("view", "A"), false],
    ["a view of B", page("view", "B"), true],
  ]),
  ...when({ A: "default", P: "noPages" }, [
    ["a document of A is no project's to answer", page("document", "A"), true],
    ["nor is a view of P", page("view", "A", "P"), true],
  ]),
  ...when({ A: "noPages", P: "nothing" }, [
    [
      "a view of P, limited in A: P's role adds none",
      page("view", "A", "P"),
      false,
    ],
  ]),
  ...when({ A: "noPages", P: "default" }, [
    [
      "a view of P, limited in A: nothing lifts it",
      page("view", "A", "P"),
      false,
    ],
  ]),
  ...when({ A: "tasks", P: "viewer" }, [
    ["a Viewer's seat on P lifts nothing: a deal", deal("A", "P"), false],
    ["a Viewer's seat on P: a task", task("A", "P"), true],
  ]),
  ...when({ A: "tasks", P: "owner" }, [
    ["nor does an owner's seat on P", deal("A", "P"), false],
  ]),
  ...when({ pod: "tasks", P: "default" }, [
    ["limited at the pod: a deal of P in A", deal("A", "P"), false],
    ["limited at the pod: a deal of P in no space", deal(null, "P"), false],
    ["limited at the pod: a task of P", task("A", "P"), true],
  ]),
  ...when({ A: "default", P: "owner" }, [
    ["no limit anywhere, an owner's seat on P", deal("A", "P"), true],
  ]),
  ...when({ A: "tasks", P: "deals" }, [
    [
      "a role given on P that names deals lifts nothing in A",
      deal("A", "P"),
      false,
    ],
  ]),
  ...when({ A: "tasks", P: "deals" }, [
    ["and says nothing of a deal filed nowhere", deal("A"), false],
  ]),
  ...when({ A: "owner", P: "tasks" }, [
    [
      "nor what is homed in a space they own",
      { ...deal(null, "P"), home: "A" },
      true,
    ],
    ["what sits in a space they own is not limited", deal("A", "P"), true],
  ]),
];
