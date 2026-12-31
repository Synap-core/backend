"use client";

/**
 * A person's May do tab: what they can do, read through the one access
 * reading (`access.forHolder`, a member's), headed by their pod role. The
 * pod role changes here by the owner's two doors (Make / Remove admin, and
 * Change the owner on their own page); a role in a space changes on Spaces.
 * Under it, the AI that acts for them: it can do no more than they can.
 */

import { addToast, Button, useDisclosure } from "@heroui/react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { agentHref } from "../../../../lib/console-nav";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../lib/trpc";
import { AccessPanel } from "../../../_lib/access/access-panel";
import { podRoleName, type PodRole } from "../../../_lib/access/roles";
import { ROLES_CATALOGS } from "../../../_lib/access/roles-copy";
import { AgentMark } from "../../../_lib/object/provenance-chips";
import { personError } from "../../../_lib/person-error";
import {
  ResourceRow,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../components/resource-row";
import { agentListName } from "../../agents/_lib/agent-roster";
import { en as agentsEn, fr as agentsFr } from "../../agents/_lib/copy";
import { en, fr } from "./copy";
import { ChangeOwnerModal } from "./owner-change";

const CATALOGS = { en, fr };
const AGENTS_CATALOGS = { en: agentsEn, fr: agentsFr };

/** AIs listed before "Show all N". */
const AI_CAP = 5;

export function PersonMayDo({
  userId,
  name,
  podRole,
  isSelf,
  viewerIsOwner,
}: {
  userId: string;
  name: string;
  /** Null while unread, or for a reader who may not read pod roles. */
  podRole: PodRole | null;
  isSelf: boolean;
  viewerIsOwner: boolean;
}) {
  const t = useT(CATALOGS);
  return (
    <AccessPanel
      holder={{ kind: "member", id: userId }}
      variant="flat"
      title={t("person.may.title")}
      lead={
        podRole ? (
          <PodRoleLead
            userId={userId}
            name={name}
            podRole={podRole}
            isSelf={isSelf}
            viewerIsOwner={viewerIsOwner}
          />
        ) : undefined
      }
    >
      <TheirAi userId={userId} name={name} isSelf={isSelf} />
    </AccessPanel>
  );
}

function PodRoleLead({
  userId,
  name,
  podRole,
  isSelf,
  viewerIsOwner,
}: {
  userId: string;
  name: string;
  podRole: PodRole;
  isSelf: boolean;
  viewerIsOwner: boolean;
}) {
  const t = useT(CATALOGS);
  const tr = useT(ROLES_CATALOGS);
  const locale = useConsoleLocale();
  const utils = trpc.useUtils();
  const changeOwner = useDisclosure();
  const setPodAdmin = trpc.workspaces.setPodAdmin.useMutation({
    onSuccess: (_res, vars) => {
      void utils.access.list.invalidate();
      void utils.access.forHolder.invalidate();
      void utils.workspaces.listPodMembers.invalidate();
      addToast({
        title: vars.admin
          ? t("admin.made", { name })
          : t("admin.removed", { name }),
        color: "default",
      });
    },
    onError: (err, vars) => {
      if (redirectToLoginIfUnauthorized(err)) return;
      addToast({
        title: vars.admin
          ? t("admin.makeFailed", { name })
          : t("admin.removeFailed", { name }),
        description: personError(err),
        color: "danger",
      });
    },
  });
  // Only the owner changes pod roles (`setPodAdmin`, `changeOwner`): their
  // own page changes the owner, anyone else's makes or removes an admin.
  const change = !viewerIsOwner ? null : podRole === "owner" ? (
    isSelf ? (
      <Button size="md" radius="md" variant="flat" onPress={changeOwner.onOpen}>
        {t("owner.change")}
      </Button>
    ) : null
  ) : isSelf ? null : (
    <Button
      size="md"
      radius="md"
      variant="flat"
      isLoading={setPodAdmin.isPending}
      onPress={() => setPodAdmin.mutate({ userId, admin: podRole !== "admin" })}
    >
      {podRole === "admin" ? t("admin.remove") : t("admin.make")}
    </Button>
  );
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="type-body font-medium text-foreground">
          {podRoleName(tr, podRole, locale)}
        </span>
        <span className="type-meta text-foreground/65">
          {tr(`role.pod.${podRole}.line`)}
        </span>
      </div>
      {change}
      {changeOwner.isOpen ? (
        <ChangeOwnerModal isOpen onClose={changeOwner.onClose} />
      ) : null}
    </div>
  );
}

/** The person's AI, each a door: it acts within what they can do. */
function TheirAi({
  userId,
  name,
  isSelf,
}: {
  userId: string;
  name: string;
  isSelf: boolean;
}) {
  const t = useT(CATALOGS);
  const ta = useT(AGENTS_CATALOGS);
  const [all, setAll] = useState(false);
  const router = useRouter();
  const agents = trpc.agentUsers.list.useQuery(
    { includeComputers: false },
    { staleTime: 30_000 }
  );
  const theirs = (agents.data ?? []).filter(
    (a) => a.createdByUserId === userId
  );
  return (
    <section className="flex flex-col gap-1 pt-2">
      <h4 className="type-caption font-medium text-foreground">
        {t("person.may.ai.title")}
      </h4>
      {agents.isLoading ? (
        <ResourceRowSkeleton count={2} />
      ) : agents.isError ? (
        <ResourceRowError
          message={t("person.may.ai.failed")}
          onRetry={() => void agents.refetch()}
        />
      ) : theirs.length === 0 ? (
        <p className="type-meta text-foreground/65">
          {t("person.may.ai.none")}
        </p>
      ) : (
        <div className="-mx-2 divide-y divide-foreground/[0.05]">
          {(all ? theirs : theirs.slice(0, AI_CAP)).map((a) => {
            const label = agentListName(a, isSelf ? userId : null, () => name, {
              synapAi: ta("synapAi.name"),
              synapAiOf: (owner) => ta("synapAi.of", { owner }),
            });
            return (
              <ResourceRow
                key={a.id}
                leading={
                  <AgentMark
                    name={label}
                    size="sm"
                    ai={a.isPersonalAgent === true}
                  />
                }
                primary={label}
                onSelect={() => router.push(agentHref(a.id))}
              />
            );
          })}
        </div>
      )}
      {theirs.length > AI_CAP ? (
        <Button
          size="sm"
          radius="md"
          variant="light"
          className="self-start"
          onPress={() => setAll((v) => !v)}
        >
          {all ? t("list.showFewer") : t("list.showAll", { n: theirs.length })}
        </Button>
      ) : null}
    </section>
  );
}
