"use client";

/**
 * "Keep your access": every way to get back into the pod, in one place.
 * The admin's last chapter (`/start/access`) and the invited member's last
 * step draw this same component (`role`); the question is asked nowhere else
 * (Home and the top bar only point here, quietly).
 *
 * It holds the passkey, authenticator-app and recovery-code doors (the same
 * section as the person's Security page, `WaysInSection`) and, when the
 * person signs in with Synap Cloud and holds no password of their own, the
 * password backup with its reason. The password itself is set on the
 * person's Security page (one door, `PASSWORD_HREF`).
 *
 * A failed read of the password facts says so with Try again; it never reads
 * as "has a password" nor as "has none". Nothing secret is read or drawn.
 */
import { usePathname } from "next/navigation";
import { Button } from "@heroui/react";
import { useT } from "../../../lib/i18n/locale-provider";
import { trpc } from "../../../lib/trpc";
import { ResourceRowError } from "../../(admin)/components/resource-row";
import { SectionCard } from "../../(admin)/components/section-card";
import {
  useAccountRecoveryStatus,
  WaysInSection,
} from "../../settings/security/SecurityView";
import { KEEP_ACCESS_ADMIN_HREF, PASSWORD_HREF } from "./keep-access-model";
import { en, fr } from "./copy";
import { usePasswordOffer } from "./use-password-offer";

const CATALOGS = { en, fr };

/** Where a sign-in a door asks for brings the person back when the page is unknown. */
const FALLBACK_RETURN = { admin: KEEP_ACCESS_ADMIN_HREF, member: "/" } as const;

export function KeepYourAccess({ role }: { role: "admin" | "member" }) {
  const t = useT(CATALOGS);
  const returnTo = usePathname() || FALLBACK_RETURN[role];
  const { status, loadStatus } = useAccountRecoveryStatus(returnTo);
  const me = trpc.users.me.useQuery(undefined, { staleTime: 300_000 });
  const { offer, retry } = usePasswordOffer();

  return (
    <div className="flex flex-col gap-6" data-keep-access={role}>
      <WaysInSection
        returnTo={returnTo}
        status={status}
        onCodesChanged={loadStatus}
        email={me.data?.email || null}
      />
      {offer.kind === "failed" ? (
        <ResourceRowError
          compact
          message={t("password.failed")}
          onRetry={retry}
        />
      ) : offer.kind === "offer" ? (
        <SectionCard title={t("password.title")} hint={t("password.reason")}>
          <Button
            as="a"
            href={PASSWORD_HREF}
            size="sm"
            radius="md"
            variant="flat"
            className="self-start"
          >
            {t("password.action")}
          </Button>
        </SectionCard>
      ) : null}
    </div>
  );
}
