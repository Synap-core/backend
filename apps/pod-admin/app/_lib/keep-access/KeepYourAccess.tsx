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
} from "../../(admin)/settings/security/SecurityView";
import { PASSWORD_HREF } from "./keep-access-model";
import { en, fr } from "./copy";
import { usePasswordOffer } from "./use-password-offer";

const CATALOGS = { en, fr };

/**
 * Both pages that draw it (`/start/access`, `/welcome`) already carry their
 * ONE filled button (Continue), so every action in here is flat (`quiet`).
 * `headingLevel` is the level of its own heading: h3 under a step's h2.
 */
export function KeepYourAccess({
  headingLevel,
}: {
  headingLevel?: "h2" | "h3";
}) {
  const t = useT(CATALOGS);
  const returnTo = usePathname() ?? "/";
  const { status, loadStatus } = useAccountRecoveryStatus(returnTo);
  // The email only adds the "Account:" line of the recovery-codes file: if
  // `users.me` fails it is null and the line is left out.
  const me = trpc.users.me.useQuery(undefined, { staleTime: 300_000 });
  const { offer, retry } = usePasswordOffer();

  return (
    <div className="flex flex-col gap-6">
      <WaysInSection
        returnTo={returnTo}
        status={status}
        onCodesChanged={loadStatus}
        email={me.data?.email || null}
        quiet
        headingLevel={headingLevel}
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
