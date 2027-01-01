"use client";

/**
 * Shown when the user is signed in but does not have the `pod_admin`
 * role (admin or owner of the pod-admin workspace). Single Card with the way
 * back (Home, which every signed-in person may open) and a sign-out button —
 * sign-out clears the Kratos cookie via the pod's logout endpoint, then
 * bounces back to login on next visit. Until 2026-10-30 Sign out was the only
 * button, and the card named a role slug.
 */

import { Button, Card, CardBody, addToast } from "@heroui/react";
import { ShieldOff, LogOut } from "lucide-react";
import Link from "next/link";
import { use } from "react";
import { consolePath } from "@synap-core/types/console";
import { signOutOfConsole } from "../../lib/kratos-flow";
import { forbiddenT } from "./copy";

export default function ForbiddenPage({
  searchParams,
}: {
  searchParams: Promise<{ for?: string }>;
}) {
  const t = forbiddenT();
  // Whose page it was: an admin refused the owner's page is an admin already.
  const owner = use(searchParams).for === "owner";
  const handleSignOut = async () => {
    try {
      await signOutOfConsole();
    } catch {
      // The pod did not confirm: stay signed in and say so.
      addToast({
        title: t("signOutFailed"),
        description: t("signOutFailedHint"),
        color: "danger",
      });
    }
  };

  return (
    <main className="flex min-h-screen items-center justify-center px-6 py-16">
      <Card
        radius="lg"
        shadow="none"
        className="
          w-full max-w-md
          bg-foreground/[0.04]
          ring-1 ring-inset ring-foreground/10
        "
      >
        <CardBody className="flex flex-col gap-5 p-8">
          <span
            aria-hidden
            className="
              glass-icon
              flex h-12 w-12 items-center justify-center
              self-start
            "
            style={{ background: "rgba(248, 113, 113, 0.18)" }}
          >
            <ShieldOff className="h-5 w-5 text-foreground/85" strokeWidth={2} />
          </span>

          <div className="flex flex-col gap-1.5">
            <h1 className="font-heading type-title font-medium tracking-tight text-foreground">
              {t(owner ? "owner.title" : "title")}
            </h1>
            <p className="type-caption leading-relaxed text-foreground/65">
              {t(owner ? "owner.body" : "body")}
            </p>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2">
            <Button
              size="sm"
              variant="light"
              radius="md"
              startContent={<LogOut className="h-3.5 w-3.5" />}
              onPress={handleSignOut}
            >
              {t("signOut")}
            </Button>
            <Button
              as={Link}
              href={consolePath({ page: "home" }) ?? "/"}
              size="sm"
              color="primary"
              radius="md"
            >
              {t("home")}
            </Button>
          </div>
        </CardBody>
      </Card>
    </main>
  );
}
