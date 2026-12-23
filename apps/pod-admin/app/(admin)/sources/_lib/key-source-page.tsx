"use client";

/**
 * The page of a connection that is only a key (`/sources/<id>`): its
 * capability brings data in, but no sync run reads with the key, so it has no
 * sync rows, rules or feed. An Object page: name, one state chip, what comes
 * in, and how it arrives. All of it comes from its `connectors.sources` row.
 */

import { resolveObjectIdentity } from "@synap-core/types/vocabulary";
import { navHref, navLabel } from "../../../../lib/console-nav";
import { useT } from "../../../../lib/i18n/locale-provider";
import { ObjectPage } from "../../../_lib/object/object-page";
import { PageShell } from "../../components/page-header";
import { SectionCard } from "../../components/section-card";
import { SOURCE_LIST_CATALOGS } from "./source-list-copy";
import { toneOfState, type CardState } from "./source-list-model";
import { WEBHOOK_SOURCE_CATALOGS } from "./webhook-source-copy";

export function KeySourcePage({
  row,
}: {
  row: {
    name: string;
    state: CardState;
    intakes: readonly { type: string; mode: string }[];
  };
}) {
  const t = useT(WEBHOOK_SOURCE_CATALOGS);
  const tList = useT(SOURCE_LIST_CATALOGS);
  return (
    <PageShell width="wide">
      <ObjectPage
        header={{
          kind: "source",
          title: row.name,
          summary: t("key.summary"),
          status: {
            kind: toneOfState(row.state),
            label: tList(`state.${row.state}`),
          },
          breadcrumb: [
            { label: navLabel("sources"), href: navHref("sources") },
            { label: row.name },
          ],
        }}
      >
        <SectionCard title={t("key.comesIn")}>
          <ul className="text-[12.5px] text-foreground/85">
            {row.intakes.map((i) => (
              <li key={i.type}>{resolveObjectIdentity(i.type).label}</li>
            ))}
          </ul>
          <p className="mt-3 text-[12.5px] text-foreground/65">
            {row.intakes.every((i) => i.mode === "push")
              ? t("key.note", { name: row.name })
              : t("key.notePull")}
          </p>
        </SectionCard>
      </ObjectPage>
    </PageShell>
  );
}
