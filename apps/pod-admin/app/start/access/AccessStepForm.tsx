"use client";

/**
 * The last chapter, "Keep your access" (`/start/access`): the shared
 * `KeepYourAccess` (passkey, authenticator app, recovery codes, and a
 * password backup for a Synap Cloud joiner), so each way is added here,
 * through its own door, without leaving onboarding. A sign-in a door asks
 * for brings the person back here. This is the ONE place the question is
 * asked; Home's card and the top bar only point here.
 *
 * Continue only records that the owner went past the step
 * (`onboarding.recordStartStep`); with fewer than two ways in it reads "Skip
 * for now" and a quiet mark keeps pointing here. The pod sends them Home. A finished journey (`revisit`) records nothing: "Done" goes Home.
 */
import Link from "next/link";
import { useState } from "react";
import { Button } from "@heroui/react";
import { navHref } from "../../../lib/console-nav";
import { useT } from "../../../lib/i18n/locale-provider";
import { KeepYourAccess } from "../../_lib/keep-access/KeepYourAccess";
import { useWaysIn } from "../../_lib/presence/ways-in/use-ways-in";
import { accessContinue } from "./_lib/access-model";
import { en, fr } from "./_lib/copy";

const CATALOGS = { en, fr };

/** Record going past the step. Throws when the pod did not record it. */
async function recordAccessStep(): Promise<void> {
  const res = await fetch("/api/start", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "access" }),
  });
  if (!res.ok) throw new Error(`The pod answered ${res.status}.`);
}

export function AccessStepForm({ revisit }: { revisit: boolean }) {
  const t = useT(CATALOGS);
  const { state } = useWaysIn();
  const [pending, setPending] = useState(false);
  const [recordFailed, setRecordFailed] = useState(false);
  const action = accessContinue(state);

  const onContinue = async () => {
    setPending(true);
    setRecordFailed(false);
    try {
      await recordAccessStep();
    } catch {
      // A failed record is shown, never passed over: the step stays.
      setRecordFailed(true);
      setPending(false);
      return;
    }
    // The SERVER decides where they go from what the pod now says.
    window.location.assign("/start");
  };

  return (
    <>
      <div className="flex flex-col gap-1.5">
        <h1 className="font-heading type-title font-semibold leading-tight tracking-tight text-foreground">
          {t("title")}
        </h1>
        <p className="type-caption text-foreground/70">{t("lead")}</p>
      </div>

      <KeepYourAccess />

      {recordFailed && (
        <p role="alert" className="type-meta text-status-down">
          {t("recordFailed")}
        </p>
      )}

      {revisit ? (
        <div className="flex">
          <Button
            as={Link}
            href="/"
            color={action === "continue" ? "primary" : "default"}
            variant={action === "continue" ? "solid" : "flat"}
            radius="md"
          >
            {t("done")}
          </Button>
        </div>
      ) : (
        <div className="flex flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              color={action === "continue" ? "primary" : "default"}
              variant={action === "continue" ? "solid" : "flat"}
              radius="md"
              isDisabled={pending}
              isLoading={pending}
              onPress={() => void onContinue()}
            >
              {t(action)}
            </Button>
            <Button
              as={Link}
              href={navHref("home")}
              variant="light"
              radius="md"
              isDisabled={pending}
            >
              {t("back")}
            </Button>
          </div>
          {action === "skip" && (
            <p className="type-meta text-foreground/60">{t("skipHint")}</p>
          )}
        </div>
      )}
    </>
  );
}
