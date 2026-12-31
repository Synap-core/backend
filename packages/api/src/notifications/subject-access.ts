/**
 * MAY THIS PERSON OPEN WHAT A NOTIFICATION IS ABOUT: asked when it is sent
 * (`NotificationService.create`) and again when it is read. It decides nothing
 * itself: the subject comes from `notice-subject.ts`, the answer from the
 * access door (`canRead` / `readableIds`), for the reader's OWN rights: the
 * grant of the request that caused the notice is set aside. A failed read
 * throws, it is never "yes" and never "no".
 */
import {
  db,
  and,
  automations,
  CANONICAL_UUID_RE,
  channels,
  chatTurns,
  documents,
  entities,
  eq,
  focusSessions,
  inArray,
  libraryGroups,
  ownedByPersonSql,
  playbooks,
  projects,
  projectTracks,
  proposals,
  runWithoutGrant,
} from "@synap/database";
import { readEvents } from "@synap/database/read-events";
import { DAY_MS } from "@synap-core/types/time";
import {
  noticeRule,
  type NoticeRef,
  type NoticeSubject,
  type OwnersWords,
  type SubjectKind,
} from "./notice-subject.js";

/** All a notice says once what it was about is gone, or closed to its reader. */
export const NO_LONGER_OPEN = "This is no longer available to you.";

/** Ids asked of one table at once. */
const BATCH = 500;

const tableOf = (kind: Exclude<SubjectKind, "workspace" | "goal_of_request">) =>
  ({
    session: focusSessions,
    channel: channels,
    track: projectTracks,
    project: projects,
    playbook: playbooks,
    document: documents,
    entity: entities,
    automation: automations,
    library_group: libraryGroups,
    proposal: proposals,
  })[kind];

/** Of `ids`, those of `kind` that `userId` may read. */
async function readableOfKind(
  userId: string,
  kind: SubjectKind,
  ids: string[]
): Promise<Set<string>> {
  // Lazy: the access registry loads every scoped table.
  const { canRead, readableIds, userPrincipal } =
    await import("../access/door.js");
  const person = userPrincipal(userId);
  if (kind === "workspace") {
    const open = await Promise.all(
      ids.map((workspace) => canRead(person, { workspace }))
    );
    return new Set(ids.filter((_, i) => open[i]));
  }
  if (kind === "goal_of_request") {
    const requests = await db
      .select({ id: proposals.id, goalId: proposals.targetId })
      .from(proposals)
      .where(
        and(inArray(proposals.id, ids), eq(proposals.targetType, "track"))
      );
    const goals = await readableOfKind(
      userId,
      "track",
      [...new Set(requests.map((r) => r.goalId ?? ""))].filter((id) =>
        CANONICAL_UUID_RE.test(id)
      )
    );
    return new Set(
      requests.filter((r) => r.goalId && goals.has(r.goalId)).map((r) => r.id)
    );
  }
  const open = new Set<string>();
  for (let i = 0; i < ids.length; i += BATCH) {
    const read = await readableIds(
      person,
      tableOf(kind),
      ids.slice(i, i + BATCH)
    );
    for (const id of read) open.add(id);
  }
  return open;
}

/** Which of `subjects` `userId` may open, by one read per kind. */
async function opensFor(
  userId: string,
  subjects: readonly NoticeSubject[]
): Promise<(subject: NoticeSubject) => boolean> {
  const asked = new Map<SubjectKind, Set<string>>();
  for (const { kinds, id } of subjects) {
    // Every id here is a uuid; anything else is no record.
    if (!id || !CANONICAL_UUID_RE.test(id)) continue;
    for (const kind of kinds) {
      asked.set(kind, (asked.get(kind) ?? new Set<string>()).add(id));
    }
  }
  const open = new Map(
    await runWithoutGrant(() =>
      Promise.all(
        [...asked].map(
          async ([kind, ids]) =>
            [kind, await readableOfKind(userId, kind, [...ids])] as const
        )
      )
    )
  );
  return ({ kinds, id }) => !!id && kinds.some((k) => open.get(k)?.has(id));
}

export interface NoticeReach {
  /** May they open what it is about? If not, there is no notice for them. */
  opens: boolean;
  /** May they open what else its words name? If not, it is not named. */
  names: boolean;
}

/** For each notice, what `userId` may open of it. */
async function reachOf(
  userId: string,
  notices: readonly NoticeRef[]
): Promise<NoticeReach[]> {
  const asked = notices.map((n) => {
    const { about, names } = noticeRule(n.type);
    const subjects = about(n);
    return {
      about: "reason" in subjects ? [] : subjects.about,
      names: names ? [names.subject(n)] : [],
    };
  });
  const opens = await opensFor(
    userId,
    asked.flatMap((a) => [...a.about, ...a.names])
  );
  return asked.map((a) => ({
    opens: a.about.every(opens),
    names: a.names.every(opens),
  }));
}

/** What `userId` may open of this one notice. */
export async function noticeReach(
  userId: string,
  notice: NoticeRef
): Promise<NoticeReach> {
  return (await reachOf(userId, [notice]))[0]!;
}

/** The general words of a type, for who may not open what else it names. */
export const unnamedWords = (type: string): { title?: string; body?: string } =>
  noticeRule(type).names?.unnamed ?? {};

type StoredNotice = NoticeRef & {
  title: string;
  body?: string;
  createdAt: Date;
};

/** Of the source ids of `notices`, those that are `userId`'s own. */
async function ownSources(
  userId: string,
  owner: OwnersWords["owner"],
  notices: readonly StoredNotice[]
): Promise<Set<string>> {
  const ids = [...new Set(notices.map((n) => n.sourceId ?? ""))].filter((id) =>
    CANONICAL_UUID_RE.test(id)
  );
  if (owner === "nobody" || ids.length === 0) return new Set();
  if (owner === "automation_owner") {
    const own = await db
      .select({ id: automations.id })
      .from(automations)
      .where(
        and(
          inArray(automations.id, ids),
          ownedByPersonSql(automations.createdBy, userId)
        )
      );
    return new Set(own.map((r) => r.id));
  }
  // A run reported to the Hub is its event; a turn of a conversation is a row.
  const oldest = Math.min(...notices.map((n) => n.createdAt.getTime()));
  const [runs, turns] = await Promise.all([
    readEvents({ since: new Date(oldest - DAY_MS) }, (ev) =>
      db
        .select({ id: ev.c.id })
        .from(ev.from)
        .where(
          and(
            ev.where,
            inArray(ev.c.id, ids),
            ownedByPersonSql(ev.c.userId, userId)
          )
        )
    ),
    db
      .select({ id: chatTurns.id })
      .from(chatTurns)
      .where(
        and(
          inArray(chatTurns.id, ids),
          ownedByPersonSql(chatTurns.userId, userId)
        )
      ),
  ]);
  return new Set([...runs, ...turns].map((r) => r.id));
}

/** The bodies as `userId` may read them: one person's words stay theirs. */
async function withOwnersWords<T extends StoredNotice>(
  userId: string,
  notices: T[]
): Promise<T[]> {
  const others = new Map<T, string>();
  const byOwner = new Map<OwnersWords["owner"], T[]>();
  for (const n of notices) {
    const words = noticeRule(n.type).ownersWords;
    if (!words || n.body === undefined) continue;
    const said = words.others(n.body);
    if (said === n.body) continue;
    others.set(n, said);
    byOwner.set(words.owner, [...(byOwner.get(words.owner) ?? []), n]);
  }
  for (const [owner, rows] of byOwner) {
    const own = await ownSources(userId, owner, rows);
    for (const n of rows) if (own.has(n.sourceId ?? "")) others.delete(n);
  }
  return notices.map((n) =>
    others.has(n) ? { ...n, body: others.get(n) } : n
  );
}

/** `values` for the columns `row` was read with. */
const over = <T extends object>(
  row: T,
  values: Record<string, unknown>
): T => ({
  ...row,
  ...Object.fromEntries(Object.entries(values).filter(([k]) => k in row)),
});

/**
 * The stored notices as `userId` may read them now. One about something they
 * do not open keeps its type, its date and its state, and says only that. One
 * that names something else they do not open says it in general words. The row
 * itself is not changed.
 */
export async function withholdUnreadable<T extends StoredNotice>(
  userId: string,
  notices: T[]
): Promise<T[]> {
  const reach = await reachOf(userId, notices);
  return withOwnersWords(
    userId,
    notices.map((n, i) => {
      const { opens, names } = reach[i]!;
      if (!opens)
        return over(n, {
          title: NO_LONGER_OPEN,
          body: "",
          workspaceUrl: null,
          actions: [],
          sourceId: null,
          groupKey: null,
          dedupeKey: null,
        });
      if (names) return n;
      return over(n, {
        ...unnamedWords(n.type),
        groupKey: null,
        dedupeKey: null,
      });
    })
  );
}
