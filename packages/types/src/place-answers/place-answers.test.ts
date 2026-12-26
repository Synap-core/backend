import { describe, expect, it } from "vitest";
import {
  ANSWERING_ROLES,
  QUESTIONS,
  ROLE_ACTS,
  ROLE_ANSWERS,
  questionOf,
  resolveAnswers,
  type QuestionName,
  type StoredAnswer,
} from "./index.js";

const WRITES = {
  "record.create": "goes_ahead",
  "record.change": "goes_ahead",
  "record.delete": "asks_first",
  "record.restore": "goes_ahead",
  "record.move": "goes_ahead",
  "record.status": "goes_ahead",
  "record.look": "goes_ahead",
  "record.merge": "goes_ahead",
  "role.add": "goes_ahead",
  "role.change": "goes_ahead",
  "role.remove": "goes_ahead",
};
const each = (answer: string | null) =>
  Object.fromEntries(ROLE_ACTS.map((act) => [act, answer]));

describe("the defaults", () => {
  // What people may do today. A default that differs changes it on every pod
  // where nobody gave an answer, without anybody's yes: never a looser one by a
  // release; ask, or write today's answer as rows first.
  it("are what each role may do today", () => {
    const list = Object.fromEntries(
      ANSWERING_ROLES.map((role) => [
        role,
        Object.fromEntries(
          ROLE_ACTS.map((act) => [act, questionOf(`${role}/${act}`).default])
        ),
      ])
    );
    expect(list).toEqual({
      "pod:admin": each(null),
      "pod:teammate": each(null),
      "space:admin": WRITES,
      "space:editor": WRITES,
      "space:viewer": each("asks_first"),
    });
    // The other questions pin theirs beside the code that asks them.
    expect([...QUESTIONS.keys()].filter((q) => q.includes("/"))).toHaveLength(
      55
    );
  });

  it("are answers of their question, which run from strict to loose", () => {
    expect(ROLE_ANSWERS).toEqual(["never", "asks_first", "goes_ahead"]);
    for (const [name, q] of QUESTIONS)
      expect(q.default === null || q.answers.includes(q.default), name).toBe(
        true
      );
  });
});

const SEAT = "space:editor/record.delete" satisfies QuestionName; // asks_first
const POD = "pod:teammate/record.delete" satisfies QuestionName; // silent
const say = (answer: string): StoredAnswer => ({ answer, locked: false });
const lock = (answer: string): StoredAnswer => ({ answer, locked: true });

type Row = StoredAnswer | null;
/** The seat's pod and space answers, then the pod role's. */
type Case = [string, [Row, Row], [Row, Row], string, string];

describe("which answer holds, for somebody with a pod role and a seat", () => {
  it.each<Case>([
    [
      "nobody said anything",
      [null, null],
      [null, null],
      "asks_first",
      "default",
    ],
    // The nearest, looser or stricter.
    [
      "the pod is looser than the default",
      [say("goes_ahead"), null],
      [null, null],
      "goes_ahead",
      "pod",
    ],
    [
      "the pod is stricter than the default",
      [say("never"), null],
      [null, null],
      "never",
      "pod",
    ],
    [
      "the space is looser than the pod",
      [say("never"), say("goes_ahead")],
      [null, null],
      "goes_ahead",
      "space",
    ],
    [
      "the space is stricter than the pod",
      [say("goes_ahead"), say("never")],
      [null, null],
      "never",
      "space",
    ],
    [
      "a space is looser than the default, which nobody touched",
      [null, say("goes_ahead")],
      [null, null],
      "goes_ahead",
      "space",
    ],
    [
      "a space is stricter than the default, which nobody touched",
      [null, say("never")],
      [null, null],
      "never",
      "space",
    ],
    // Across both roles.
    [
      "the pod role's answer before the seat's default",
      [null, null],
      [say("goes_ahead"), null],
      "goes_ahead",
      "pod",
    ],
    [
      "the seat's space before the pod role's pod",
      [null, say("goes_ahead")],
      [say("never"), null],
      "goes_ahead",
      "space",
    ],
    [
      "the pod role's space before the seat's pod",
      [say("never"), null],
      [null, say("goes_ahead")],
      "goes_ahead",
      "space",
    ],
    // Equally near: the stricter, whichever role it is.
    [
      "both in the space",
      [null, say("goes_ahead")],
      [null, say("asks_first")],
      "asks_first",
      "space",
    ],
    [
      "both in the space, turned round",
      [null, say("asks_first")],
      [null, say("goes_ahead")],
      "asks_first",
      "space",
    ],
    [
      "both in the pod",
      [say("goes_ahead"), null],
      [say("never"), null],
      "never",
      "pod",
    ],
    // A lock is a limit, never a push.
    [
      "a lock against a looser space",
      [lock("asks_first"), say("goes_ahead")],
      [null, null],
      "asks_first",
      "lock",
    ],
    [
      "a loose lock leaves a stricter space alone",
      [lock("goes_ahead"), say("never")],
      [null, null],
      "never",
      "space",
    ],
    [
      "a lock where the space says nothing",
      [lock("goes_ahead"), null],
      [null, null],
      "goes_ahead",
      "lock",
    ],
    [
      "the pod role's lock against the seat's space",
      [null, say("goes_ahead")],
      [lock("never"), null],
      "never",
      "lock",
    ],
    [
      "a loose lock on one role leaves the other's stricter answer",
      [say("never"), null],
      [lock("goes_ahead"), null],
      "never",
      "pod",
    ],
    [
      "the stricter of two locks",
      [lock("asks_first"), say("goes_ahead")],
      [lock("never"), null],
      "never",
      "lock",
    ],
    // A word that is no answer is read as the strictest.
    [
      "an unknown word in the space",
      [say("goes_ahead"), say("sometimes")],
      [null, null],
      "never",
      "space",
    ],
    [
      "an unknown word in a lock",
      [lock("sometimes"), say("goes_ahead")],
      [null, null],
      "never",
      "lock",
    ],
  ])("%s", (_what, seat, podRole, answer, from) => {
    expect(
      resolveAnswers([
        { question: SEAT, pod: seat[0], space: seat[1] },
        { question: POD, pod: podRole[0], space: podRole[1] },
      ])
    ).toMatchObject({ answer, from });
  });

  it("the space's own answer is told beside the one that holds", () => {
    const own = (pod: Row, space: Row) =>
      resolveAnswers([{ question: SEAT, pod, space }]);
    // The same word from both: the lock holds it, and the space said it too.
    expect(own(lock("goes_ahead"), say("goes_ahead"))).toEqual({
      answer: "goes_ahead",
      from: "lock",
      own: "goes_ahead",
    });
    expect(own(lock("goes_ahead"), null)).toEqual({
      answer: "goes_ahead",
      from: "lock",
      own: null,
    });
    expect(own(lock("never"), say("goes_ahead"))).toMatchObject({
      answer: "never",
      own: "goes_ahead",
    });
    expect(own(say("goes_ahead"), null)).toMatchObject({ own: null });
    expect(own(null, say("sometimes"))).toMatchObject({ own: "never" });
  });

  it("over every mix: never beyond a lock, and else the strictest of the nearest", () => {
    const rows: Row[] = [
      null,
      ...ROLE_ANSWERS.flatMap((a) => [say(a), lock(a)]),
    ];
    const loose = (word: string) =>
      (ROLE_ANSWERS as readonly string[]).indexOf(word);
    let seen = 0;
    for (const seatPod of rows)
      for (const seatSpace of rows)
        for (const rolePod of rows)
          for (const roleSpace of rows) {
            const { answer } = resolveAnswers([
              { question: SEAT, pod: seatPod, space: seatSpace },
              { question: POD, pod: rolePod, space: roleSpace },
            ])!;
            const at = (...of: Row[]) =>
              of.flatMap((row) => (row ? [loose(row.answer)] : []));
            const near = [at(seatSpace, roleSpace), at(seatPod, rolePod), [1]];
            const locks = [seatPod, rolePod].filter((row) => row?.locked);
            expect(loose(answer)).toBe(
              Math.min(...near.find((l) => l.length > 0)!, ...at(...locks))
            );
            seen++;
          }
    expect(seen).toBe(7 ** 4);
  });
});

describe("where nothing answers", () => {
  it("a silent role gives no answer, never `goes ahead`", () => {
    expect(resolveAnswers([{ question: POD }])).toBeNull();
    expect(resolveAnswers([])).toBeNull();
  });

  it("a question that is not in the list is refused", () => {
    const unknown = "space:editor/record.explode" as QuestionName;
    expect(() => questionOf(unknown)).toThrow(/No such question/);
    expect(() => resolveAnswers([{ question: unknown }])).toThrow(
      /No such question/
    );
  });
});
