"use client";

/**
 * Member Home's quiet pointer back to `/welcome` while a setup step is open
 * (`finishSetupLineDue`, `welcome/_lib/welcome-model.ts`): one line, one link,
 * no button. While the facts are being read, or a read failed, it draws
 * nothing: a nudge, not the door (`/welcome` says the failure itself).
 */
import Link from "next/link";
import { useT } from "../../../../lib/i18n/locale-provider";
import { useMemberSetupFacts } from "../../../welcome/_lib/use-member-setup-facts";
import {
  finishSetupLineDue,
  memberSetupSteps,
} from "../../../welcome/_lib/welcome-model";
import { en, fr } from "./copy";

const CATALOGS = { en, fr };

export function FinishSetupLine() {
  const t = useT(CATALOGS);
  const { facts } = useMemberSetupFacts();
  if (!finishSetupLineDue(memberSetupSteps(facts))) return null;
  return (
    <p className="mb-5 type-caption text-foreground/65">
      {t("finishSetup.line")}{" "}
      <Link
        href="/welcome"
        className="rounded-sm font-medium text-foreground underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
      >
        {t("finishSetup.open")}
      </Link>
    </p>
  );
}
