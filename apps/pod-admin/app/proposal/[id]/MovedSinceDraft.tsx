/**
 * Said over a waiting document edit whose document was written to since it was
 * drafted (`movedSinceDraft`): what is drawn is the edit on the text as it is
 * now, and that is what to review.
 */

import { AlertTriangle } from "lucide-react";
import { proposalPageT } from "./copy";

export function MovedSinceDraft() {
  return (
    <p
      data-moved-since-draft=""
      className="flex items-start gap-1.5 type-meta font-medium text-warning"
    >
      <AlertTriangle aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      {proposalPageT()("doc.movedSince")}
    </p>
  );
}
