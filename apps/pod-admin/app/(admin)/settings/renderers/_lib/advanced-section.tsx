"use client";

/**
 * Settings › Renderers › Advanced: Packs, Signature and Local pack, closed at
 * rest. It opens by itself when one of them has a problem that needs the
 * person, read from the same answers the cards draw (react-query shares them).
 */
import { useState, type ReactNode } from "react";
import { Accordion, AccordionItem } from "@heroui/react";
import { trpc } from "../../../../../lib/trpc";
import { useT } from "../../../../../lib/i18n/locale-provider";
import { DISCLOSURE_INDICATOR_PROPS } from "../../../../_lib/object/disclosure";
import { bannerState } from "../../../../_lib/object/content/local-pack/local-pack-model";
import { useLocalPack } from "../../../../_lib/object/content/local-pack/local-pack-provider";
import { readRenderersStatus } from "../../../../_lib/object/content/use-object-renderer";
import { catalogTrustView } from "../../../display/renderers/_lib/catalog-trust";
import { en, fr } from "../../../display/renderers/_lib/copy";
import { isForbidden } from "../../../display/renderers/_lib/renderers-model";

const CATALOGS = { en, fr };

const BROKEN_LOCAL_PACK: readonly (string | null)[] = [
  "build-failed",
  "not-answering",
  "refused",
  "needs-ops",
];

function useAdvancedProblem(): boolean {
  const sources = trpc.marketplace.sources.list.useQuery(undefined, {
    retry: false,
    staleTime: 60_000,
  });
  const status = trpc.renderers.status.useQuery(undefined, { retry: false });
  const pack = useLocalPack();

  const trust = sources.data ? catalogTrustView(sources.data) : null;
  const signature =
    (sources.isError && !isForbidden(sources.error)) ||
    // Held, or a sentence of the pod's with no mark: a check that did not pass.
    trust?.trust === "held" ||
    (trust !== null && trust.trust === null && trust.line !== null);
  const packs =
    status.isError ||
    (status.data !== undefined && !readRenderersStatus(status.data));
  const local =
    pack.available &&
    BROKEN_LOCAL_PACK.includes(
      bannerState(pack.connection, pack.tab, pack.settings)
    );
  return signature || packs || local;
}

export function AdvancedSection({ children }: { children: ReactNode }) {
  const t = useT(CATALOGS);
  const problem = useAdvancedProblem();
  const [opened, setOpened] = useState(false);
  return (
    <Accordion
      className="px-0"
      variant="light"
      selectedKeys={problem || opened ? ["advanced"] : []}
      onSelectionChange={(keys) =>
        setOpened(keys === "all" || keys.has("advanced"))
      }
    >
      <AccordionItem
        key="advanced"
        aria-label={t("page.advanced")}
        {...DISCLOSURE_INDICATOR_PROPS}
        title={<span className="type-caption">{t("page.advanced")}</span>}
      >
        <div className="flex flex-col gap-4 pb-2">{children}</div>
      </AccordionItem>
    </Accordion>
  );
}
