/**
 * EVERY ANSWER A POD OR A SPACE CAN CHANGE: one list of questions, one rule for
 * which answer holds (founder, 26 Dec 2026: every permission is a default with
 * a setting; the nearest answer wins, unless the pod locks it).
 *
 * NO ANSWER OPENS what somebody cannot read. Reach is asked first, elsewhere,
 * and nothing here lifts its refusal. Within that a space may well be looser
 * than the pod or a default: that is what an answer is for. Where nothing
 * answers ({@link resolveAnswers} gives null) reach decides alone: it never
 * means "goes ahead".
 *
 * A default is no row: a row is there only where somebody changed it. So a
 * default changed here changes what people may do on every pod without
 * anybody's yes. The test pins each of them; one never becomes looser by a
 * release.
 *
 * Pure: safe in the pod, the browser, relay and the CLI.
 */

export type Place = "pod" | "space";

export interface Question {
  /** Every answer there is, from the strictest to the loosest. */
  answers: readonly [string, ...string[]];
  /** Null: silent. Nothing is said until somebody gives an answer. */
  default: string | null;
  /** Where an answer may be given. */
  places: readonly Place[];
  /** Who may: the owners and admins of the place. Never an AI. */
  changedBy: "managers";
}

/** What a role says about an act, from the strictest to the loosest. */
export const ROLE_ANSWERS = ["never", "asks_first", "goes_ahead"] as const;
export type RoleAnswer = (typeof ROLE_ANSWERS)[number];

/** The roles that are asked. An owner is not: nobody may lock them out. */
export const ANSWERING_ROLES = [
  "pod:admin",
  "pod:teammate",
  "space:admin",
  "space:editor",
  "space:viewer",
] as const;
export type AnsweringRole = (typeof ANSWERING_ROLES)[number];

export const ROLE_ACTS = [
  "record.create",
  "record.change",
  "record.delete",
  "record.restore",
  "record.move",
  "record.status",
  "record.look",
  "record.merge",
  "role.add",
  "role.change",
  "role.remove",
] as const;
export type RoleAct = (typeof ROLE_ACTS)[number];

/**
 * The acts a check reads today. Only these are shown to be changed: an answer
 * nothing reads would change nothing. A test pins that each one has a reader;
 * an act joins the list with its check.
 */
export const ANSWERED_ROLE_ACTS = [
  "record.delete",
] as const satisfies readonly RoleAct[];
export type AnsweredRoleAct = (typeof ANSWERED_ROLE_ACTS)[number];

/** The roles in a space whose answers a person may change. */
export const SPACE_ANSWERING_ROLES = [
  "space:admin",
  "space:editor",
  "space:viewer",
] as const satisfies readonly AnsweringRole[];
export type SpaceAnsweringRole = (typeof SPACE_ANSWERING_ROLES)[number];

export type QuestionName = `${AnsweringRole}/${RoleAct}`;

function roleDefault(role: AnsweringRole, act: RoleAct): RoleAnswer | null {
  switch (role) {
    case "pod:admin":
    case "pod:teammate":
      return null;
    case "space:admin":
    case "space:editor":
      // Deleting is to go ahead too (founder, 25 Dec 2026, decision c941f5e8),
      // as the last switch: the owner is first shown who gains it.
      return act === "record.delete" ? "asks_first" : "goes_ahead";
    case "space:viewer":
      return "asks_first";
  }
}

export const QUESTIONS: ReadonlyMap<string, Question> = new Map(
  ANSWERING_ROLES.flatMap((role) =>
    ROLE_ACTS.map((act): [QuestionName, Question] => [
      `${role}/${act}`,
      {
        answers: ROLE_ANSWERS,
        default: roleDefault(role, act),
        places: ["pod", "space"],
        changedBy: "managers",
      },
    ])
  )
);

/** The question of that name; one that is not in the list is refused. */
export function questionOf(name: QuestionName): Question {
  const question = QUESTIONS.get(name);
  if (!question) throw new Error(`No such question: ${name}`);
  return question;
}

/** A row as it is stored. */
export interface StoredAnswer {
  answer: string;
  /** The pod's lock limits the spaces. A space's only guards who changes it. */
  locked: boolean;
}

/** One question, with what the pod and the space say to it, if anything. */
export interface Asked {
  question: QuestionName;
  pod?: StoredAnswer | null;
  space?: StoredAnswer | null;
}

export interface Resolved {
  answer: string;
  /** Who says so. `lock`: the pod, and no space goes beyond it. */
  from: "lock" | "space" | "pod" | "default";
  /**
   * What the space itself says, also where a lock says the same; null: nothing.
   * For whoever needs the space's own yes, and not the pod's for it.
   */
  own: string | null;
}

/**
 * The answer that holds, or null when nothing answers. Somebody who holds two
 * roles is asked by both; the questions must share their answers.
 *
 *  1. The nearest answer: a space's, else the pod's, else a default. A silent
 *     default is no answer. Equally near, the stricter.
 *  2. A lock of the pod is a LIMIT: whatever is looser gives way to it. A space
 *     may still be stricter.
 *
 * A stored word that is none of the question's answers counts as its strictest.
 */
export function resolveAnswers(asked: readonly Asked[]): Resolved | null {
  const scale: readonly string[] = asked[0]
    ? questionOf(asked[0].question).answers
    : [];
  const strictest = (words: readonly string[]): string | undefined =>
    scale[Math.min(...words.map((word) => Math.max(scale.indexOf(word), 0)))];

  const nearest: Record<Exclude<Resolved["from"], "lock">, string[]> = {
    space: [],
    pod: [],
    default: [],
  };
  const locks: string[] = [];
  for (const { question, pod, space } of asked) {
    const known = questionOf(question);
    if (known.answers !== scale)
      throw new Error(
        `${question} has other answers than ${asked[0]!.question}`
      );
    if (space) nearest.space.push(space.answer);
    if (pod) nearest.pod.push(pod.answer);
    if (pod?.locked) locks.push(pod.answer);
    if (known.default !== null) nearest.default.push(known.default);
  }

  const from = (["space", "pod", "default"] as const).find(
    (place) => nearest[place].length > 0
  );
  if (!from) return null;
  const answer = strictest(nearest[from])!;
  const own = from === "space" ? answer : null;
  const limit = locks.length > 0 ? strictest(locks)! : null;
  return limit !== null && strictest([limit, answer]) === limit
    ? { answer: limit, from: "lock", own }
    : { answer, from, own };
}
