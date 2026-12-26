/** The rows both capture-clarification tests serialise. */

export const FORMS: Array<Record<string, unknown>> = [
  { dueDate: "2026-09-20", empty: "", nothing: null, missing: undefined },
  { tags: ["q3", "sales"], owner: { id: "u1" }, count: 0, done: false },
  {},
  // A typed key must never reach the model's context.
  { name: "Acme", apiKey: { kind: "new", value: "sk-live-abc123" } },
  // An `existing` ref is a pointer, not a credential — passes through. This row
  // separates "redact any object" from "redact only a NEW secret".
  { apiKey: { kind: "existing", ref: "vault://abc" } },
  // `kind:"new"` with a non-string value is not the secret shape (the predicate
  // requires a string) — passes through, exactly as the client mirror does.
  { odd: { kind: "new", value: 5 } },
];

export const QUESTION_ROWS: Array<[string | undefined | null, string]> = [
  [undefined, "Answer: X (confirm)"],
  [null, "b"],
  ["   ", "b"],
  [
    "Which Alice?",
    "Answer: Alice (link_entity, entityId=e-1) — Links to Alice at Acme",
  ],
  ["Q?", ""],
  ["  Padded?  ", "body"],
  // L2's client-side pins, mirrored.
  [" Which? ", "b"],
  ["", "Answer: X (confirm)"],
  ["\n", "Answer: X (confirm)"],
];
