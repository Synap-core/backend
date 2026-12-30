"use client";

/**
 * What approving changes, in ONE sentence at the head of the change
 * (`changeSentence`, the shared reading), then the changes the record below
 * does not draw: a secret (that it changes, never its value) and a field with
 * no reader's word. `OtherDetails` lists the rest of the request, folded:
 * nothing the request carries is left unsaid.
 */

import {
  changeSentence,
  fieldLine,
  groupLines,
  type ChangeSentenceRow,
  type FieldsView,
} from "@synap-core/types/proposals/readings";
import { proposalPageT } from "./copy";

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

export function OtherDetails({ fields }: { fields: FieldsView }) {
  const rows = [...fields.other, ...fields.records.flatMap((r) => r.other)];
  if (rows.length === 0) return null;
  return (
    <details data-other-details="" className="type-meta text-foreground/65">
      <summary className="cursor-pointer">
        {proposalPageT()("fields.other", { n: rows.length })}
      </summary>
      <ul className="flex flex-col gap-0.5 pt-1">
        {rows.map((row, i) => (
          <li key={`${row.path}:${i}`} className="break-words">
            {fieldLine(row)}
          </li>
        ))}
      </ul>
    </details>
  );
}
