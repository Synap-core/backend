"use client";

/**
 * `/review?ids=<a>,<b>,…` — a set of requests an agent gathered and handed
 * over as ONE link (`reviewSetUrl`, the `synap_list_proposals` reply), for
 * the person to approve in one press.
 *
 * The session page's own Proposed changes section, narrowed to the set
 * (`ProposedChangesSection proposalIds`): the same rows, the same Approve
 * all (everything but what needs the person's input, decision d3bf0b7b;
 * structure first, each bound to the revision shown, each refusal named) and
 * what needs input listed apart, each a door to its own review. The link
 * carries no authority: it narrows what is
 * read, and every request is still read and approved through the reader's
 * own floors on the pod.
 */

import { PageHeader, PageShell } from "../../components/page-header";
import { ResourceRowEmpty } from "../../components/resource-row";
import { ProposedChangesSection } from "../../../_lib/object/views/session-needs-you";
import { objectViewsT } from "../../../_lib/object/views/copy";
import { reviewSetOf } from "./review-rows";

export function ReviewSetPage({ param }: { param: string }) {
  const t = objectViewsT();
  const set = reviewSetOf(param) ?? { ids: [], ignored: 0 };
  return (
    <PageShell>
      <PageHeader title={t("set.title")} description={t("set.description")} />
      <div className="flex flex-col gap-3">
        {set.ignored > 0 && (
          <p className="text-[12.5px] text-foreground/65">
            {t("set.ignored", { n: set.ignored })}
          </p>
        )}
        {set.ids.length === 0 ? (
          <ResourceRowEmpty message={t("set.noIds")} />
        ) : (
          <ProposedChangesSection proposalIds={set.ids} />
        )}
      </div>
    </PageShell>
  );
}
