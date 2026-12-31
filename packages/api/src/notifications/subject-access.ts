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
  documents,
  entities,
  eq,
  focusSessions,
  inArray,
  libraryGroups,
  playbooks,
  projects,
  projectTracks,
  proposals,
  runWithoutGrant,
} from "@synap/database";
import {
  noticeSubjects,
  type NoticeRef,
  type SubjectKind,
} from "./notice-subject.js";

/** All a notice says once its reader lost access to what it was about. */
export const NO_LONGER_OPEN = "You no longer have access to this.";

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

/** For each notice, whether `userId` may open what it is about. */
async function openNotices(
  userId: string,
  notices: readonly NoticeRef[]
): Promise<boolean[]> {
  const subjects = notices.map(noticeSubjects);
  const asked = new Map<SubjectKind, Set<string>>();
  for (const s of subjects) {
    if ("reason" in s) continue;
    for (const { kinds, id } of s.about) {
      // Every id here is a uuid; anything else is no record.
      if (!id || !CANONICAL_UUID_RE.test(id)) continue;
      for (const kind of kinds) {
        asked.set(kind, (asked.get(kind) ?? new Set<string>()).add(id));
      }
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
  return subjects.map(
    (s) =>
      "reason" in s ||
      s.about.every(
        ({ kinds, id }) => !!id && kinds.some((k) => open.get(k)?.has(id))
      )
  );
}

/** May `userId` open what this notice is about? */
export async function mayOpenNotice(
  userId: string,
  notice: NoticeRef
): Promise<boolean> {
  return (await openNotices(userId, [notice]))[0]!;
}

/**
 * The stored notices as `userId` may read them now: one whose subject they no
 * longer open keeps its type, its date and its state, and says only that.
 */
export async function withholdUnreadable<
  T extends NoticeRef & { title: string },
>(userId: string, notices: T[]): Promise<T[]> {
  const open = await openNotices(userId, notices);
  return notices.map((n, i) => {
    if (open[i]) return n;
    const blank = {
      title: NO_LONGER_OPEN,
      body: "",
      workspaceUrl: null,
      actions: [],
      sourceId: null,
      groupKey: null,
      dedupeKey: null,
    };
    return {
      ...n,
      ...Object.fromEntries(Object.entries(blank).filter(([k]) => k in n)),
    };
  });
}
