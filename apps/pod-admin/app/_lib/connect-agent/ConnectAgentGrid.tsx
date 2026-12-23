"use client";

/**
 * PLACEHOLDER: the UI lane replaces this body with the agent tile grid once
 * the founder pins its design. The seam is the signature: both onboarding
 * flows (`/start/ai` for an admin, the `ai` step of `/welcome` for a member)
 * render `<ConnectAgentGrid audience=… />` and nothing else of the picture.
 * Its words are neutral on purpose: a member reads them too.
 */
import type { Catalog } from "@synap-core/types/i18n";
import { useT } from "../../../lib/i18n/locale-provider";

const en = {
  placeholder: "Pick the AI you use, and connect it here.",
} as const;

const fr: Catalog<typeof en> = {
  placeholder: "Choisissez l’IA que vous utilisez, et connectez-la ici.",
};

const CATALOGS = { en, fr };

export function ConnectAgentGrid({
  audience,
}: {
  audience: "admin" | "member";
}) {
  const t = useT(CATALOGS);
  return (
    <p
      data-connect-agent-grid={audience}
      className="type-caption text-foreground/70"
    >
      {t("placeholder")}
    </p>
  );
}
