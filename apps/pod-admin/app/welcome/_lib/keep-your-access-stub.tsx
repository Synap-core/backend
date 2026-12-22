"use client";

/**
 * TODO(merge): THIS FILE IS A STAND-IN. Lane ACCESS builds the real
 * `KeepYourAccess` ({ role: 'admin' | 'member' }: the passkey offer, plus the
 * password backup for a Synap Cloud joiner) in `app/_lib/keep-access/`. When
 * it lands, change the ONE import in `welcome-view.tsx` to
 * `../../_lib/keep-access` and delete this file.
 *
 * Until then it offers the passkey through the page every "Add a passkey"
 * already opens, and says nothing about a password.
 */
import { Button } from "@heroui/react";
import { KeyRound } from "lucide-react";
import { useT } from "../../../lib/i18n/locale-provider";
import { WELCOME_CATALOGS } from "./copy";

export function KeepYourAccess({ role }: { role: "admin" | "member" }) {
  const t = useT(WELCOME_CATALOGS);
  return (
    <div className="flex flex-col items-start gap-2" data-keep-access={role}>
      <p className="text-[13px] leading-relaxed text-foreground/70">
        {t("access.lead")}
      </p>
      <Button
        as="a"
        href="/settings/security/passkeys"
        size="sm"
        radius="md"
        variant="flat"
        startContent={<KeyRound aria-hidden className="h-3.5 w-3.5" />}
      >
        {t("access.add")}
      </Button>
    </div>
  );
}
