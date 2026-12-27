"use client";

/**
 * Where the person is signed in to a pod app, on its page: one row per
 * browser, each with Sign out, and Sign out everywhere when there are several.
 *
 * It ships with "one key per browser" (backend 0587) on purpose: signing in
 * again used to end every earlier sign-in, a stranger's included. It no longer
 * does, so this list is where a person sees and ends one that is not theirs.
 *
 * Signing out only takes access away: no proof is asked, and what the app may
 * do is kept (that is Revoke's, on the same page).
 */

import { useState } from "react";
import { Button, addToast } from "@heroui/react";
import { Globe } from "lucide-react";
import { trpc } from "../../../lib/trpc";
import { formatRelative, readableError } from "../../../lib/format";
import { useT } from "../../../lib/i18n/locale-provider";
import { ConfirmModal } from "../../(admin)/components/confirm-modal";
import {
  ResourceRow,
  ResourceRowError,
} from "../../(admin)/components/resource-row";
import { en, fr } from "./copy";

const CATALOGS = { en, fr };

/** What the open confirm is about: one browser, or all of them. */
type Pending = { kind: "one"; id: string; when: string } | { kind: "all" };

export function AppSignInsSection({
  publicId,
  appName,
}: {
  publicId: string;
  /** A Synap app by its name, any other app by its domain (as the consent). */
  appName: string;
}) {
  const t = useT(CATALOGS);
  const signIns = trpc.apps.signIns.useQuery({ publicId }, { retry: false });
  const [pending, setPending] = useState<Pending | null>(null);

  /** Close the confirm on the answer, and read the list again either way. */
  const settled = {
    onError: (err: { message: string }) => {
      setPending(null);
      addToast({
        title: t("signIns.signOutFailed"),
        description: readableError(err.message) ?? t("signIns.tryAgain"),
        color: "danger",
      });
      void signIns.refetch();
    },
  };
  const signOutOne = trpc.apps.signOutBrowser.useMutation({
    ...settled,
    onSuccess: async () => {
      await signIns.refetch();
      setPending(null);
      addToast({ title: t("signIns.doneOne") });
    },
  });
  const signOutAll = trpc.apps.signOutEverywhere.useMutation({
    ...settled,
    onSuccess: async () => {
      await signIns.refetch();
      setPending(null);
      addToast({ title: t("signIns.doneAll") });
    },
  });

  /** The confirm modal's answer: sign out what it is about. */
  function signOutPending() {
    if (!pending) return;
    if (pending.kind === "all") signOutAll.mutate({ publicId });
    else signOutOne.mutate({ publicId, signInId: pending.id });
  }

  const rows = signIns.data ?? null;

  return (
    <section
      className="mt-6 flex flex-col gap-2"
      aria-labelledby="pod-sign-ins"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="pod-sign-ins" className="text-sm font-medium text-foreground">
          {rows
            ? t("signIns.title", { n: rows.length })
            : t("signIns.titleUnknown")}
        </h2>
        {rows && rows.length > 1 ? (
          <Button
            size="sm"
            variant="light"
            color="danger"
            className="min-h-10"
            onPress={() => setPending({ kind: "all" })}
          >
            {t("signIns.signOutAll")}
          </Button>
        ) : null}
      </div>

      {signIns.isError ? (
        <ResourceRowError
          message={t("signIns.failed")}
          retrying={signIns.isFetching}
          onRetry={() => void signIns.refetch()}
        />
      ) : !rows ? (
        <div
          aria-busy="true"
          className="h-14 rounded-lg bg-foreground/10 motion-safe:animate-pulse"
        >
          <span className="sr-only" role="status">
            {t("signIns.loading")}
          </span>
        </div>
      ) : rows.length === 0 ? (
        <p className="text-xs text-foreground/65">
          {t("signIns.empty", { app: appName })}
        </p>
      ) : (
        <>
          <div className="divide-y divide-foreground/[0.05] rounded-lg border border-foreground/10 bg-content1">
            {rows.map((row) => {
              const when = formatRelative(row.lastActiveAt);
              return (
                <ResourceRow
                  key={row.id}
                  Icon={Globe}
                  wrap
                  primary={
                    row.signedInAt
                      ? t("signIns.signedIn", {
                          when: formatRelative(row.signedInAt),
                        })
                      : t("signIns.signedInUnknown")
                  }
                  secondary={t("signIns.lastActive", { when })}
                  actions={
                    <Button
                      size="sm"
                      variant="flat"
                      className="min-h-10"
                      aria-label={t("signIns.signOutOne", { when })}
                      onPress={() =>
                        setPending({ kind: "one", id: row.id, when })
                      }
                    >
                      {t("signIns.signOut")}
                    </Button>
                  }
                />
              );
            })}
          </div>
          {rows.length > 1 ? (
            <p className="max-w-2xl text-pretty text-xs text-foreground/65">
              {t("signIns.hint")}
            </p>
          ) : null}
        </>
      )}

      <ConfirmModal
        isOpen={pending !== null}
        onClose={() => setPending(null)}
        onConfirm={signOutPending}
        title={
          pending?.kind === "all"
            ? t("signIns.confirmAllTitle", { app: appName })
            : t("signIns.confirmOneTitle", { app: appName })
        }
        consequence={
          <p>
            {pending?.kind === "one"
              ? t("signIns.confirmOne", { app: appName, when: pending.when })
              : t("signIns.confirmAll", { app: appName })}
          </p>
        }
        confirmLabel={
          pending?.kind === "all"
            ? t("signIns.signOutAll")
            : t("signIns.signOut")
        }
        cancelLabel={t("signIns.cancel")}
        isPending={signOutOne.isPending || signOutAll.isPending}
      />
    </section>
  );
}
