"use client";

/**
 * What approving changes, in ONE sentence at the head of the change
 * (`changeSentence`, the shared reading), then the changes the record below
 * does not draw: a secret (that it changes, never its value) and a field with
 * no reader's word. How the request travels (its operation, its ids) changes
 * nothing and is not drawn: the raw request is under Advanced.
 */

import {
  changeSentence,
  groupLines,
  type ChangeSentenceRow,
  type FieldsView,
} from "@synap-core/types/proposals/readings";

export function RequestChange({
  row,
  fields,
}: {
  row: ChangeSentenceRow;
  fields: FieldsView;
}) {
  const notDrawn = groupLines({ ...fields, shown: [] });
  return (
    <div data-request-change="" className="flex min-w-0 flex-col gap-1">
      <p data-change-sentence="" className="type-body text-foreground">
        {changeSentence([row])}
      </p>
      {notDrawn.map((line, i) => (
        <p key={i} className="break-words type-caption text-foreground/80">
          {line}
        </p>
      ))}
    </div>
  );
}
