"use client";

/**
 * The page of a connection that is only a key (`/sources/<id>`): its
 * capability brings data in, but no sync run reads with the key, so it has no
 * sync rows, rules or feed. An Object page: name, one state chip, what comes
 * in, and how it arrives. All of it comes from its `connectors.sources` row.
 */

import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  addToast,
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
} from "@heroui/react";
import { MoreHorizontal } from "lucide-react";
import { resolveObjectIdentity } from "@synap-core/types/vocabulary";
import { trpc } from "../../../../lib/trpc";
import { readableError } from "../../../../lib/format";
import { ConfirmModal } from "../../components/confirm-modal";
import { navHref } from "../../../../lib/console-nav";
import { navWord } from "../../components/copy";
import { useT } from "../../../../lib/i18n/locale-provider";
import { ObjectPage } from "../../../_lib/object/object-page";
import { PageShell } from "../../components/page-header";
import { SectionCard } from "../../components/section-card";
import type { Crumb } from "./service-page-model";
import { SOURCE_LIST_CATALOGS } from "./source-list-copy";
import { toneOfState, type CardState } from "./source-list-model";
import { WEBHOOK_SOURCE_CATALOGS } from "./webhook-source-copy";

export function KeySourcePage({
  row,
  serviceCrumb,
}: {
  /** The service step of the breadcrumb; null = it names no service. */
  serviceCrumb: Crumb | null;
  row: {
    /** The row's `secrets` id: what `connectors.removeKeySource` takes. */
    id: string;
    name: string;
    state: CardState;
    intakes: readonly { type: string; mode: string }[];
  };
}) {
  const t = useT(WEBHOOK_SOURCE_CATALOGS);
  const tList = useT(SOURCE_LIST_CATALOGS);
  const router = useRouter();
  const utils = trpc.useUtils();
  const [removing, setRemoving] = useState(false);
  const leave = () => {
    setRemoving(false);
    void utils.connectors.sources.invalidate();
    router.push(navHref("sources"));
  };
  const remove = trpc.connectors.removeKeySource.useMutation({
    onSuccess: () => {
      addToast({ title: t("key.remove.done"), color: "default" });
      leave();
    },
    onError: (err) => {
      // The pod's code, never its English: what to do is in the catalog.
      const code = err.data?.code;
      if (code === "NOT_FOUND") {
        addToast({ title: t("key.remove.gone"), color: "default" });
        leave();
        return;
      }
      setRemoving(false);
      addToast({
        title: t("key.remove.failed"),
        description:
          code === "FORBIDDEN"
            ? t("key.remove.forbidden")
            : readableError(err.message),
        color: "danger",
      });
    },
  });
  return (
    <PageShell width="wide">
      <ObjectPage
        header={{
          kind: "source",
          title: row.name,
          summary: t("key.summary"),
          status: {
            kind: toneOfState(row.state),
            label: tList(`state.${row.state}`),
          },
          overflow: (
            <Dropdown placement="bottom-end">
              <DropdownTrigger>
                <Button
                  isIconOnly
                  size="sm"
                  variant="light"
                  radius="md"
                  aria-label={t("more.label")}
                  title={t("more.label")}
                >
                  <MoreHorizontal className="h-4 w-4" aria-hidden />
                </Button>
              </DropdownTrigger>
              <DropdownMenu aria-label={t("more.label")}>
                <DropdownItem
                  key="remove"
                  className="text-danger"
                  color="danger"
                  onPress={() => setRemoving(true)}
                >
                  {t("key.remove")}
                </DropdownItem>
              </DropdownMenu>
            </Dropdown>
          ),
          breadcrumb: [
            { label: navWord("sources"), href: navHref("sources") },
            ...(serviceCrumb ? [serviceCrumb] : []),
            { label: row.name },
          ],
        }}
      >
        <ConfirmModal
          isOpen={removing}
          onClose={() => setRemoving(false)}
          onConfirm={() => remove.mutate({ sourceId: row.id })}
          title={t("key.remove.title", { name: row.name })}
          consequence={t("key.remove.consequence", { name: row.name })}
          confirmLabel={t("key.remove.confirm")}
          isPending={remove.isPending}
        />
        <SectionCard title={t("key.comesIn")}>
          <ul className="text-[12.5px] text-foreground/85">
            {row.intakes.map((i) => (
              <li key={i.type}>{resolveObjectIdentity(i.type).label}</li>
            ))}
          </ul>
          <p className="mt-3 text-[12.5px] text-foreground/65">
            {row.intakes.every((i) => i.mode === "push")
              ? t("key.note", { name: row.name })
              : t("key.notePull")}
          </p>
        </SectionCard>
      </ObjectPage>
    </PageShell>
  );
}
