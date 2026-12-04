"use client";

/**
 * In the decision bar on an object's page, in place of the verbs: a request
 * that needs a choice only its request page offers (which existing record
 * it means, the values a tool runs with) is decided there (founder F5,
 * design fe9803a4 §3.2). One sentence and one door.
 */

import { Button } from "@heroui/react";
import { ArrowUpRight } from "lucide-react";
import { openIn } from "../../../../lib/open-in";
import { useT } from "../../../../lib/i18n/locale-provider";
import { PROPOSED_CHANGES_CATALOGS } from "./copy";

export function DecideOnRequestPage({ proposalId }: { proposalId: string }) {
  const t = useT(PROPOSED_CHANGES_CATALOGS);
  const href = openIn({
    kind: "object",
    objectKind: "proposal",
    id: proposalId,
  }).href;
  return (
    <div data-decide-there="" className="flex flex-col gap-2">
      <p className="text-[12.5px] text-foreground/80">
        {t("decideThere.text")}
      </p>
      <div>
        <Button
          as="a"
          href={href}
          color="primary"
          className="min-h-11 px-3 sm:px-4"
          endContent={<ArrowUpRight aria-hidden className="h-4 w-4" />}
        >
          {t("decideThere.door")}
        </Button>
      </div>
    </div>
  );
}
