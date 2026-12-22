"use client";

/**
 * Accounts → the person's provider accounts (P2 slice 6): each connected one
 * a row that opens its own landing (`/accounts/connect?service=`, where it can
 * be reconnected or disconnected), and ONE "Connect an account" that opens a
 * list of what may still be connected (ui-composition §12). A failed read is
 * said, never drawn as "none connected"; no broker is explained.
 */

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
} from "@heroui/react";
import { ArrowRight, ChevronDown } from "lucide-react";
import { resolveServiceName } from "@synap-core/types/service-marks";
import { resolveStatusLabel } from "@synap-core/types/vocabulary";
import { trpc } from "../../../lib/trpc";
import { useT } from "../../../lib/i18n/locale-provider";
import { SectionCard } from "../../(admin)/components/section-card";
import {
  ResourceRow,
  ResourceRowEmpty,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../(admin)/components/resource-row";
import { ServiceMark } from "../../_lib/object/service-mark";
import { accountsConnectPath } from "../connect/_lib/landing-model";
import { ACCOUNTS_CATALOGS } from "./copy";
import { accountsView, type AccountsRead } from "./accounts-model";
import { connectT } from "../../_lib/connect/copy";

export function AccountsSection() {
  const t = useT(ACCOUNTS_CATALOGS);
  const router = useRouter();
  const providers = trpc.connectors.providers.useQuery(undefined, {
    retry: false,
    staleTime: 30_000,
  });
  const read: AccountsRead = providers.error
    ? { state: "failed" }
    : providers.data
      ? { state: "read", answer: providers.data }
      : { state: "loading" };
  const view = accountsView(read);
  const open = (service: string) =>
    router.push(accountsConnectPath({ service, returnTo: "/accounts" }));

  const picker =
    view.kind === "read" && view.connectable.length > 0 ? (
      <Dropdown placement="bottom-end">
        <DropdownTrigger>
          <Button
            size="sm"
            color={view.connected.length === 0 ? "primary" : "default"}
            variant={view.connected.length === 0 ? "solid" : "flat"}
            radius="md"
            endContent={<ChevronDown aria-hidden className="h-3.5 w-3.5" />}
            data-accounts-connect=""
          >
            {t("accounts.connect")}
          </Button>
        </DropdownTrigger>
        <DropdownMenu
          aria-label={t("accounts.pick")}
          className="max-h-[360px] min-w-[220px] max-w-[320px] overflow-y-auto"
          onAction={(key) => open(String(key))}
        >
          {view.connectable.map((id) => (
            <DropdownItem
              key={id}
              startContent={<ServiceMark service={id} size={16} decorative />}
            >
              {resolveServiceName(id)}
            </DropdownItem>
          ))}
        </DropdownMenu>
      </Dropdown>
    ) : null;

  return (
    <SectionCard
      title={t("accounts.title")}
      hint={
        view.kind === "read"
          ? t("accounts.hint", { n: view.connected.length })
          : undefined
      }
      actions={picker}
    >
      {view.kind === "loading" && <ResourceRowSkeleton count={2} />}
      {view.kind === "failed" && (
        <ResourceRowError
          message={t("accounts.unreadable")}
          onRetry={() => void providers.refetch()}
        />
      )}
      {view.kind === "no_broker" && (
        <ResourceRowEmpty message={t("accounts.noBroker")} />
      )}
      {view.kind === "read" && view.connected.length === 0 && (
        <div data-accounts-empty="" className="flex flex-col gap-1 px-3 py-6">
          <p className="text-[13.5px] text-foreground">{t("accounts.empty")}</p>
          <p className="text-[12.5px] text-foreground/65">
            {t("accounts.emptyWhy")}
          </p>
        </div>
      )}
      {view.kind === "read" && view.connected.length > 0 && (
        <div className="-mx-2 divide-y divide-foreground/[0.05]">
          {view.connected.map((row) => (
            <ResourceRow
              key={row.id}
              leading={<ServiceMark service={row.id} size={18} decorative />}
              primary={resolveServiceName(row.id)}
              status={
                row.waitsOnApproval
                  ? { kind: "stale", label: connectT()("pending.mark") }
                  : { kind: "healthy", label: resolveStatusLabel("connected") }
              }
              onSelect={() => open(row.id)}
            />
          ))}
        </div>
      )}
      {view.kind === "read" && view.connected.length > 0 && (
        <Link
          href="/sources?whose=mine"
          data-accounts-sources-door=""
          className="mt-3 inline-flex items-center gap-1 text-[12.5px] font-medium text-primary underline-offset-2 hover:underline"
        >
          {t("accounts.sourcesDoor")}
          <ArrowRight className="h-3 w-3" aria-hidden />
        </Link>
      )}
    </SectionCard>
  );
}
