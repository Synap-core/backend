"use client";

/**
 * A person's May do tab: what they can do, read through the one access
 * reading (`access.forHolder`, a member's), headed by their pod role. The
 * pod role changes here by the owner's two doors (Make / Remove admin, and
 * Change the owner on their own page); a role in a space changes on Spaces.
 * Under it, the AI that acts for them: it can do no more than they can.
 */

import { addToast, Button, useDisclosure } from "@heroui/react";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { agentHref, navHref } from "../../../../lib/console-nav";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../lib/trpc";
import { AccessPanel } from "../../../_lib/access/access-panel";
import { TeamRolePicker } from "../../../_lib/access/team-role-picker";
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
  viewerIsAdmin,
}: {
  userId: string;
  name: string;
  /** Null while unread, or for a reader who may not read pod roles. */
  podRole: PodRole | null;
  isSelf: boolean;
  viewerIsOwner: boolean;
  viewerIsAdmin: boolean;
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
            viewerIsAdmin={viewerIsAdmin}
          />
        ) : undefined
      }
    >
      {viewerIsAdmin ? <ProjectSeatPicker userId={userId} /> : null}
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
  viewerIsAdmin,
}: {
  userId: string;
  name: string;
  podRole: PodRole;
  isSelf: boolean;
  viewerIsOwner: boolean;
  viewerIsAdmin: boolean;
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
      {/* A pod member is given a role for the whole pod here; an owner and
          admins are made by the owner's doors. */}
      {viewerIsAdmin && podRole === "member" ? (
        <PodSeatPicker userId={userId} />
      ) : null}
      {change}
      {changeOwner.isOpen ? (
        <ChangeOwnerModal isOpen onClose={changeOwner.onClose} />
      ) : null}
    </div>
  );
}

/**
 * The role picker of the POD seat: what the seat holds is read
 * (`grantRoles.seatTeamRole`). A failed read is said, with Retry, in place of
 * the picker: it never claims "as their seat" for a pointer it could not
 * read, and never turns into a bare "Give a role".
 */
export function PodSeatPicker({ userId }: { userId: string }) {
  const tr = useT(ROLES_CATALOGS);
  const seat = trpc.grantRoles.seatTeamRole.useQuery(
    { userId, at: { kind: "pod" } },
    { staleTime: 30_000 }
  );
  if (seat.isError)
    return (
      <ResourceRowError
        compact
        message={tr("pick.seatFailed")}
        onRetry={() => void seat.refetch()}
      />
    );
  return (
    <TeamRolePicker
      userId={userId}
      at={{ kind: "pod" }}
      placeName={tr("pick.pod")}
      seatRole={seat.data?.seatRole ?? "member"}
      teamRoleId={seat.data?.teamRoleId ?? null}
      // A pod seat the pod does not know is the honest "no read": a GIVE.
      known={Boolean(seat.data)}
      isDisabled={seat.isLoading}
    />
  );
}

/** Project seats drawn before "Show all N projects". */
const PROJECTS_SHOWN = 5;

/**
 * A person's PROJECT seats, as rows like the Spaces tab: the project (a
 * door) and the role picker of that seat, which shows what it holds
 * (`grantRoles.projectSeats`). No project seat, nothing is drawn; a failed
 * read is said, with Retry.
 */
export function ProjectSeatPicker({ userId }: { userId: string }) {
  const tr = useT(ROLES_CATALOGS);
  const router = useRouter();
  const seats = trpc.grantRoles.projectSeats.useQuery(
    { userId },
    { staleTime: 30_000 }
  );
  const [all, setAll] = useState(false);
  if (seats.isError)
    return (
      <ResourceRowError
        message={tr("pick.seatFailed")}
        onRetry={() => void seats.refetch()}
      />
    );
  const list = seats.data ?? [];
  if (list.length === 0) return null;
  const shown = all ? list : list.slice(0, PROJECTS_SHOWN);
  return (
    <section className="flex flex-col gap-1 pt-2">
      <h4 className="type-caption font-medium text-foreground">
        {tr("pick.projects.title")}
      </h4>
      <div className="-mx-2 divide-y divide-foreground/[0.05]">
        {shown.map((p) => {
          const name = p.projectName ?? tr("pick.project.hidden");
          return (
            <ResourceRow
              key={p.projectId}
              wrap
              primary={name}
              onSelect={
                p.projectName
                  ? () =>
                      router.push(
                        `${navHref("projects")}/${encodeURIComponent(p.projectId)}`
                      )
                  : undefined
              }
              actions={
                <TeamRolePicker
                  userId={userId}
                  at={{ kind: "project", projectId: p.projectId }}
                  placeName={name}
                  seatRole={p.seatRole}
                  teamRoleId={p.teamRoleId}
                />
              }
            />
          );
        })}
      </div>
      {!all && list.length > PROJECTS_SHOWN ? (
        <div>
          <Button
            size="sm"
            variant="light"
            radius="md"
            onPress={() => setAll(true)}
          >
            {tr("pick.projects.showAll", { n: list.length })}
          </Button>
        </div>
      ) : null}
    </section>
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
