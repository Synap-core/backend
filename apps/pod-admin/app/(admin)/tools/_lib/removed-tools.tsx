"use client";

/**
 * The built-in tools somebody removed from this pod, under one closed line at
 * the end of the Tools list, each with "Put back" (`usePutBackBuiltIn`, with
 * the person's proof: it comes back on). A pod admin's: nobody else reads it.
 * None removed: no line. A read that failed says so, never "none".
 */

import { addToast, Button } from "@heroui/react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useId, useState } from "react";
import { resolveActionLabel } from "@synap-core/types/vocabulary";
import { trpc } from "../../../../lib/trpc";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { readableError } from "../../../../lib/format";
import { verbDisplayName } from "../../../../lib/governance-rules/tool-approvals-model";
import { useT } from "../../../../lib/i18n/locale-provider";
import { kindIcon } from "../../../_lib/object/kind-icon";
import { usePutBackBuiltIn } from "../../../_lib/presence/use-sensitive-actions";
import { ResourceRow, ResourceRowError } from "../../components/resource-row";
import { useConsoleGate } from "../../components/side-nav-role";
import { TOOLS_CATALOGS } from "./copy";

const SkillIcon = kindIcon("skill");
const nameOf = (verbId: string) => verbDisplayName({ verbId });

export function RemovedTools() {
  const t = useT(TOOLS_CATALOGS);
  const id = useId();
  const [open, setOpen] = useState(false);
  const utils = trpc.useUtils();
  const removed = trpc.capabilities.removedBuiltIns.useQuery(undefined, {
    enabled: useConsoleGate() === "admin",
    retry: false,
  });
  // Refused or not, the pod says what is there now.
  const readAgain = () => {
    void utils.capabilities.removedBuiltIns.invalidate();
    void utils.capabilities.catalog.invalidate();
    void utils.capabilities.compositions.invalidate();
  };
  const putBack = usePutBackBuiltIn({
    onSuccess: (_res, { name }) => {
      readAgain();
      addToast({
        title: t("removed.done", { name: nameOf(name) }),
        color: "success",
      });
    },
    onError: (err, { name }) => {
      if (redirectToLoginIfUnauthorized(err)) return;
      readAgain();
      addToast({
        title: t("removed.notDone", { name: nameOf(name) }),
        description: readableError(err.message),
        color: "danger",
      });
    },
  });

  if (removed.isError)
    return (
      <ResourceRowError
        message={t("removed.failed")}
        onRetry={() => void removed.refetch()}
      />
    );
  const tools = removed.data?.tools ?? [];
  if (tools.length === 0) return null;
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <div className="flex flex-col gap-1">
      <Button
        size="sm"
        variant="light"
        radius="md"
        className="self-start"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        startContent={<Chevron size={14} aria-hidden />}
        onPress={() => setOpen((o) => !o)}
      >
        {t("removed.fold", { n: tools.length })}
      </Button>
      {open && (
        <div id={id} className="-mx-2 divide-y divide-foreground/[0.05]">
          {tools.map((name) => (
            <ResourceRow
              key={name}
              Icon={SkillIcon}
              primary={nameOf(name)}
              actions={
                <Button
                  size="sm"
                  variant="flat"
                  radius="md"
                  aria-label={`${resolveActionLabel("put_back")}: ${nameOf(name)}`}
                  isDisabled={putBack.isPending}
                  isLoading={
                    putBack.isPending && putBack.variables?.name === name
                  }
                  onPress={() => putBack.mutate({ name })}
                >
                  {resolveActionLabel("put_back")}
                </Button>
              }
            />
          ))}
        </div>
      )}
    </div>
  );
}
