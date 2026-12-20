"use client";

/**
 * Accounts → Secrets: the person's OWN vault (moved here from `/my-vault`, P2
 * slice 6), and the one place on the web that adds a new one (`NewSecretForm`
 * → `secretsVault.create`, slice 5). Each secret is a door to its own page
 * (`/my-vault/<id>`: grants, usage, compromised, delete).
 *
 * What it keeps from `/my-vault` and why: it never reveals a value
 * (`secretsVault.reveal` is not called: a browser tab left open on a borrowed
 * machine must not be a plaintext door), and it never says "zero-knowledge"
 * (the pod holds the key that lets an agent use a secret you give it; what
 * the vault guarantees is that it is yours alone). `secretsVault.delete`, not
 * `deleteSecret`: the former is filtered on the owner, the latter on the
 * secret's workspace.
 */

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button, addToast } from "@heroui/react";
import { KeyRound, Plus, ShieldAlert, Trash2 } from "lucide-react";
import { resolveObjectNoun } from "@synap-core/types/vocabulary";
import { trpc } from "../../../lib/trpc";
import { formatRelative } from "../../../lib/format";
import { redirectToLoginIfUnauthorized } from "../../../lib/auth-redirect";
import { useT } from "../../../lib/i18n/locale-provider";
import { SectionCard } from "../../(admin)/components/section-card";
import { ConfirmModal } from "../../(admin)/components/confirm-modal";
import {
  ResourceRow,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../(admin)/components/resource-row";
import { NewSecretForm } from "../../_lib/secret/new-secret-field";
import { NEW_SECRET_CATALOGS } from "../../_lib/secret/copy";
import { ACCOUNTS_CATALOGS } from "./copy";

/**
 * The Watchtower counters `getSecurityStats` returns: each a column read on
 * the server, none decrypts anything. Shown only when non-zero (an absent
 * count says zero, and the person cannot fill it).
 */
const ATTENTION = [
  "compromised",
  "reused",
  "weakPasswords",
  "oldPasswords",
  "noTotp",
] as const;

/** One row of `secretsVault.list`: metadata only, never the encrypted blob. */
interface VaultSecretRow {
  id: string;
  name: string;
  type: string;
  category: string | null;
  isCompromised: boolean;
  lastAccessedAt: Date | string | null;
  updatedAt: Date | string;
}

export function SecretsSection() {
  const t = useT(ACCOUNTS_CATALOGS);
  const nt = useT(NEW_SECRET_CATALOGS);
  const router = useRouter();
  const utils = trpc.useUtils();
  const secrets = trpc.secretsVault.list.useQuery(undefined, { retry: false });
  const [adding, setAdding] = useState(false);
  // "Add a new secret" unmounts while the form is open: when the form folds
  // away (Cancel, Save), focus goes back to it, never to the page body (S7).
  const addButton = useRef<HTMLButtonElement>(null);
  const [refocusAdd, setRefocusAdd] = useState(false);
  useEffect(() => {
    if (adding || !refocusAdd) return;
    addButton.current?.focus();
    setRefocusAdd(false);
  }, [adding, refocusAdd]);
  const closeForm = () => {
    setAdding(false);
    setRefocusAdd(true);
  };
  const [pendingDelete, setPendingDelete] = useState<VaultSecretRow | null>(
    null
  );
  const remove = trpc.secretsVault.delete.useMutation({
    onSuccess: async () => {
      setPendingDelete(null);
      await utils.secretsVault.invalidate();
      addToast({ title: t("secrets.deleted"), color: "default" });
    },
    onError: (err) => {
      setPendingDelete(null);
      if (redirectToLoginIfUnauthorized(err)) return;
      // The catalog's words, never the pod's English (i18n.md §8).
      addToast({ title: t("secrets.deleteFailed"), color: "danger" });
    },
  });

  const stats = trpc.secretsVault.getSecurityStats.useQuery(undefined, {
    retry: false,
  });
  useEffect(() => {
    if (secrets.error) redirectToLoginIfUnauthorized(secrets.error);
  }, [secrets.error]);
  const attention = ATTENTION.map((key) => ({
    key,
    n: stats.data?.[key] ?? 0,
  })).filter((a) => a.n > 0);
  const rows = (secrets.data ?? []) as VaultSecretRow[];

  const describe = (s: VaultSecretRow) =>
    [
      // The one door for a secret type's noun: `api_key` → "API key".
      resolveObjectNoun(s.type),
      s.category,
      t("secrets.updated", { at: formatRelative(s.updatedAt) }),
      s.lastAccessedAt
        ? t("secrets.lastUsed", { at: formatRelative(s.lastAccessedAt) })
        : t("secrets.neverUsed"),
    ]
      .filter(Boolean)
      .join(" · ");

  return (
    <div id="secrets">
      <SectionCard
        title={t("secrets.title")}
        hint={secrets.data ? t("secrets.hint", { n: rows.length }) : undefined}
        actions={
          !adding && !secrets.error ? (
            <Button
              ref={addButton}
              size="sm"
              radius="md"
              variant="flat"
              startContent={<Plus aria-hidden className="h-3.5 w-3.5" />}
              data-secrets-add=""
              onPress={() => setAdding(true)}
            >
              {nt("new.open")}
            </Button>
          ) : null
        }
      >
        {adding && (
          <div className="mb-3 rounded-lg p-3 ring-1 ring-inset ring-foreground/10">
            <NewSecretForm
              autoFocusName
              onCancel={closeForm}
              onCreated={(made) => {
                closeForm();
                addToast({
                  title: t("secrets.saved", { name: made.name }),
                  color: "success",
                });
              }}
            />
          </div>
        )}
        {secrets.isLoading ? (
          <ResourceRowSkeleton count={2} />
        ) : secrets.error ? (
          <ResourceRowError
            message={t("secrets.unreadable")}
            onRetry={() => void secrets.refetch()}
          />
        ) : rows.length === 0 ? (
          !adding && (
            <div
              data-secrets-empty=""
              className="flex flex-col gap-1 px-3 py-6"
            >
              <p className="text-[13.5px] text-foreground">
                {t("secrets.empty")}
              </p>
              <p className="text-[12.5px] text-foreground/65">
                {t("secrets.emptyWhy")}
              </p>
            </div>
          )
        ) : (
          <div className="-mx-2 divide-y divide-foreground/[0.05]">
            {rows.map((secret) => (
              <ResourceRow
                key={secret.id}
                Icon={KeyRound}
                primary={secret.name}
                secondary={describe(secret)}
                onSelect={() => router.push(`/my-vault/${secret.id}`)}
                status={
                  secret.isCompromised
                    ? { kind: "down", label: t("secrets.compromised") }
                    : undefined
                }
                actions={
                  <Button
                    isIconOnly
                    size="sm"
                    radius="md"
                    variant="light"
                    className="min-h-10 text-foreground/65"
                    aria-label={t("secrets.delete", { name: secret.name })}
                    isLoading={
                      remove.isPending && remove.variables?.id === secret.id
                    }
                    onPress={() => setPendingDelete(secret)}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                }
              />
            ))}
          </div>
        )}
      </SectionCard>
      {attention.length > 0 && (
        <div className="mt-5">
          <SectionCard title={t("attention.title")} hint={t("attention.hint")}>
            <ul className="flex flex-col gap-2.5">
              {attention.map((a) => (
                <li key={a.key} className="flex items-start gap-2.5">
                  <ShieldAlert
                    className="mt-0.5 h-4 w-4 shrink-0 text-status-stale"
                    strokeWidth={2}
                    aria-hidden
                  />
                  <p className="text-[12.5px] leading-relaxed text-foreground/80">
                    {t(`attention.${a.key}` as const, { n: a.n })}
                  </p>
                </li>
              ))}
            </ul>
          </SectionCard>
        </div>
      )}
      <ConfirmModal
        isOpen={pendingDelete !== null}
        onClose={() => setPendingDelete(null)}
        onConfirm={() => {
          if (pendingDelete) remove.mutate({ id: pendingDelete.id });
        }}
        title={t("secrets.deleteTitle", { name: pendingDelete?.name ?? "" })}
        consequence={t("secrets.deleteConsequence")}
        confirmLabel={t("secrets.deleteConfirm")}
        isPending={
          remove.isPending && remove.variables?.id === pendingDelete?.id
        }
      />
    </div>
  );
}
