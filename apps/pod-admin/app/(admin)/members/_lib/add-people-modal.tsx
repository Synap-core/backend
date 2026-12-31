"use client";

/**
 * Add people — invite one email, pod-wide or into chosen workspaces, and
 * hand back the invite link(s) (the email is a bonus when the pod can send).
 */

import {
  Button,
  Checkbox,
  Input,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  Autocomplete,
  AutocompleteItem,
  Radio,
  RadioGroup,
  Spinner,
} from "@heroui/react";
import { Check, Copy, Mail } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { trpc } from "../../../../lib/trpc";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { ResourceRowError } from "../../components/resource-row";
import { personError } from "../../../_lib/person-error";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import type { InviteMailIssue } from "../../../_lib/object/share/page-people-model";
import { en, fr } from "./copy";
import { podInviteSentence } from "./pod-invite-words";
import { ROLES_CATALOGS } from "../../../_lib/access/roles-copy";
import { podRoleName } from "../../../_lib/access/roles";
import {
  inviteRoleOptions,
  type PickerRole,
} from "../../../_lib/access/team-role-options";

const CATALOGS = { en, fr };

type InviteResultItem = {
  token: string;
  emailSent: boolean;
  emailIssue?: InviteMailIssue | null;
  workspaceName?: string;
};

/** Roles drawn as radios; beyond this, a searchable list. */
const ROLE_RADIOS_MAX = 5;

/** The line each default row says about itself. */
const SYSTEM_ROLE_LINES = {
  member: "role.pod.member.line",
  owner: "role.member.owner.line",
  admin: "role.member.admin.line",
  editor: "role.member.editor.line",
  viewer: "role.member.viewer.line",
} as const;

export function AddPeopleModal({
  isOpen,
  onClose,
  spaceId = null,
  email: initialEmail = "",
  excludeSpaceIds,
}: {
  isOpen: boolean;
  onClose: () => void;
  /** Opened from a space's people: that space is already picked. */
  spaceId?: string | null;
  /** Opened from a person's page: their address, and into spaces. */
  email?: string;
  /** Spaces they are already in: not offered. */
  excludeSpaceIds?: readonly string[];
}) {
  const t = useT(CATALOGS);
  const [email, setEmail] = useState(initialEmail);
  const tr = useT(ROLES_CATALOGS);
  const locale = useConsoleLocale();
  // The team role the invite gives (0608): none picked is Member, the pod's
  // default; the pod refuses one wider than the inviter's own.
  const [teamRoleId, setTeamRoleId] = useState<string | null>(null);
  const [scope, setScope] = useState<"pod" | "workspaces">(
    spaceId || initialEmail ? "workspaces" : "pod"
  );
  const [selectedWs, setSelectedWs] = useState<Set<string>>(
    () => new Set(spaceId ? [spaceId] : [])
  );
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<InviteResultItem[] | null>(null);
  const [sending, setSending] = useState(false);
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const utils = trpc.useUtils();
  const wsQuery = trpc.workspaces.adminListAll.useQuery(undefined, {
    enabled: isOpen && scope === "workspaces",
    staleTime: 60_000,
  });

  const openSpaces = trpc.workspaces.podInviteSpaces.useQuery(undefined, {
    enabled: isOpen && scope === "pod",
  });

  useEffect(() => {
    if (wsQuery.isError) {
      redirectToLoginIfUnauthorized(wsQuery.error);
    }
  }, [wsQuery.isError, wsQuery.error]);

  const userWorkspaces = useMemo(
    () =>
      (wsQuery.data ?? []).filter((ws) => {
        const s = (ws.settings ?? {}) as Record<string, unknown>;
        return (
          s.systemSlug !== "pod-admin" && !excludeSpaceIds?.includes(ws.id)
        );
      }),
    [wsQuery.data, excludeSpaceIds]
  );

  const rolesQuery = trpc.grantRoles.list.useQuery(undefined, {
    enabled: isOpen,
    staleTime: 30_000,
  });
  const roleOptions = useMemo(
    () =>
      inviteRoleOptions(
        (rolesQuery.data ?? []) as readonly (PickerRole & { id: string })[]
      ),
    [rolesQuery.data]
  );
  const pickedRoleId = teamRoleId ?? roleOptions[0]?.id ?? null;
  const roleNameOf = (r: PickerRole) =>
    r.systemKey ? podRoleName(tr, r.systemKey, locale) : r.name;
  // One line per role: a default row says what it is, a custom one its own
  // description.
  const roleLineOf = (r: PickerRole & { description?: string | null }) => {
    const key = r.systemKey as keyof typeof SYSTEM_ROLE_LINES | null;
    // A default row outside these five has no line of its own: its
    // description, else none.
    if (key && key in SYSTEM_ROLE_LINES) return tr(SYSTEM_ROLE_LINES[key]);
    return r.description?.trim() || null;
  };

  const createInvite = trpc.workspaces.createInvite.useMutation();

  const origin = typeof window !== "undefined" ? window.location.origin : "";

  async function handleSubmit() {
    const trimEmail = email.trim();
    if (!trimEmail) return;
    if (scope === "workspaces" && selectedWs.size === 0) {
      setError("Select at least one workspace.");
      return;
    }
    setError(null);
    setSending(true);
    try {
      if (scope === "pod") {
        const data = await createInvite.mutateAsync({
          type: "pod",
          email: trimEmail,
          ...(pickedRoleId ? { teamRoleId: pickedRoleId } : {}),
        });
        setResults([
          {
            token: data.token,
            emailSent: data.emailSent,
            emailIssue: data.emailIssue,
          },
        ]);
      } else {
        const items: InviteResultItem[] = [];
        for (const wsId of Array.from(selectedWs)) {
          const ws = userWorkspaces.find((w) => w.id === wsId);
          const data = await createInvite.mutateAsync({
            type: "workspace",
            workspaceId: wsId,
            email: trimEmail,
            ...(pickedRoleId ? { teamRoleId: pickedRoleId } : {}),
          });
          items.push({
            token: data.token,
            emailSent: data.emailSent,
            emailIssue: data.emailIssue,
            workspaceName: ws?.name,
          });
        }
        setResults(items);
      }
      void utils.workspaces.listInvites.invalidate();
    } catch (err) {
      setError(personError(err, "Failed to create invite"));
    } finally {
      setSending(false);
    }
  }

  function handleCopy(url: string, idx: number) {
    void navigator.clipboard.writeText(url).then(() => {
      setCopiedIdx(idx);
      if (copyTimer.current) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopiedIdx(null), 2000);
    });
  }

  function handleClose() {
    setEmail(initialEmail);
    setTeamRoleId(null);
    setScope(spaceId || initialEmail ? "workspaces" : "pod");
    setSelectedWs(new Set(spaceId ? [spaceId] : []));
    setError(null);
    setResults(null);
    setSending(false);
    onClose();
  }

  // A pod invite waits until the form could say what it gives.
  const canSubmit =
    !!email.trim() &&
    !sending &&
    (scope === "pod" ? Boolean(openSpaces.data) : selectedWs.size > 0);

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      placement="center"
      size="md"
      isDismissable={!sending}
    >
      <ModalContent>
        <ModalHeader className="flex flex-col gap-1 border-b border-foreground/[0.06] px-6 py-4">
          <h2 className="type-body font-medium text-foreground">Add people</h2>
          <p className="type-meta text-foreground/65">
            {results
              ? "Share these invite links with the recipient."
              : "Invite links are valid for 7 days."}
          </p>
        </ModalHeader>

        <ModalBody className="gap-4 px-6 py-4">
          {results ? (
            <div className="flex flex-col gap-2">
              {results.map((r, i) => {
                const url = `${origin}/invite/${r.token}`;
                return (
                  <div key={r.token} className="flex flex-col gap-1.5">
                    {r.workspaceName ? (
                      <span className="type-label font-medium text-foreground/65">
                        {r.workspaceName}
                      </span>
                    ) : null}
                    <div
                      className={`rounded-md px-3 py-1.5 type-meta ring-1 ring-inset ${r.emailSent ? "bg-status-healthy/10 text-status-healthy ring-status-healthy/20" : "bg-foreground/[0.04] text-foreground/60 ring-foreground/10"}`}
                    >
                      {t(
                        `add.mail.${r.emailSent ? "sent" : (r.emailIssue ?? "not_sent")}`
                      )}
                    </div>
                    <div className="flex items-center gap-2 rounded-md bg-foreground/[0.04] px-3 py-2 ring-1 ring-inset ring-foreground/10">
                      <span className="flex-1 truncate font-mono type-label text-foreground/65">
                        {url}
                      </span>
                      <Button
                        isIconOnly
                        size="sm"
                        variant="flat"
                        radius="md"
                        onPress={() => handleCopy(url, i)}
                        aria-label="Copy"
                      >
                        {copiedIdx === i ? (
                          <Check className="h-3.5 w-3.5 text-status-healthy" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <>
              <Input
                label="Email"
                type="email"
                placeholder="colleague@example.com"
                value={email}
                onValueChange={setEmail}
                radius="md"
                variant="flat"
                startContent={
                  <Mail className="h-3.5 w-3.5 text-foreground/40" />
                }
                isDisabled={sending}
              />

              {rolesQuery.isError ? (
                <ResourceRowError
                  message={tr("invite.role.failed")}
                  onRetry={() => void rolesQuery.refetch()}
                />
              ) : // Up to five roles: one radio with its line each; more than
              // five: a searchable list.
              roleOptions.length <= ROLE_RADIOS_MAX ? (
                <RadioGroup
                  label={tr("invite.role.label")}
                  description={tr("invite.role.hint")}
                  size="sm"
                  value={pickedRoleId ?? ""}
                  isDisabled={sending || rolesQuery.isLoading}
                  onValueChange={setTeamRoleId}
                  classNames={{
                    label: "type-meta font-medium text-foreground/70",
                  }}
                >
                  {roleOptions.map((r) => (
                    <Radio
                      key={r.id}
                      value={r.id}
                      description={roleLineOf(r) ?? undefined}
                    >
                      {roleNameOf(r)}
                    </Radio>
                  ))}
                </RadioGroup>
              ) : (
                <Autocomplete
                  label={tr("invite.role.label")}
                  description={tr("invite.role.hint")}
                  selectedKey={pickedRoleId}
                  onSelectionChange={(key) => {
                    if (key) setTeamRoleId(String(key));
                  }}
                  isLoading={rolesQuery.isLoading}
                  isDisabled={sending}
                  allowsCustomValue={false}
                  radius="md"
                  variant="flat"
                >
                  {roleOptions.map((r) => (
                    <AutocompleteItem
                      key={r.id}
                      description={roleLineOf(r) ?? undefined}
                    >
                      {roleNameOf(r)}
                    </AutocompleteItem>
                  ))}
                </Autocomplete>
              )}

              <div className="flex flex-col gap-1.5">
                <span className="type-meta font-medium text-foreground/70">
                  Access scope
                </span>
                <div className="flex gap-1 rounded-md bg-foreground/[0.04] p-1">
                  {(["pod", "workspaces"] as const).map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => setScope(s)}
                      disabled={sending}
                      className={`flex-1 rounded py-1.5 type-meta font-medium transition-colors ${scope === s ? "bg-foreground/[0.08] text-foreground" : "text-foreground/65 hover:text-foreground"}`}
                    >
                      {s === "pod" ? "Pod-wide" : "Specific workspaces"}
                    </button>
                  ))}
                </div>
                {scope === "pod" ? (
                  openSpaces.data ? (
                    <p className="type-meta text-foreground/65">
                      {podInviteSentence(openSpaces.data.map((s) => s.name))}
                    </p>
                  ) : openSpaces.isError ? (
                    <ResourceRowError
                      message="Couldn’t read which spaces are open to the pod."
                      onRetry={() => void openSpaces.refetch()}
                    />
                  ) : (
                    <div className="h-8 rounded-md bg-foreground/[0.04] shimmer-pulse" />
                  )
                ) : null}
              </div>

              {scope === "workspaces" && (
                <div className="flex flex-col gap-1.5">
                  <span className="type-meta font-medium text-foreground/70">
                    Workspaces
                  </span>
                  {wsQuery.isLoading ? (
                    <div className="h-20 rounded-md bg-foreground/[0.04] shimmer-pulse" />
                  ) : userWorkspaces.length === 0 ? (
                    <p className="type-meta text-foreground/65">
                      No workspaces found.
                    </p>
                  ) : (
                    <div className="flex max-h-40 flex-col gap-1 overflow-y-auto rounded-md bg-foreground/[0.03] p-2 ring-1 ring-inset ring-foreground/10">
                      {userWorkspaces.map((ws) => (
                        <Checkbox
                          key={ws.id}
                          size="sm"
                          isSelected={selectedWs.has(ws.id)}
                          onValueChange={(checked) => {
                            setSelectedWs((prev) => {
                              const next = new Set(prev);
                              if (checked) next.add(ws.id);
                              else next.delete(ws.id);
                              return next;
                            });
                          }}
                          classNames={{
                            label: "type-meta text-foreground/80",
                          }}
                        >
                          {ws.name}
                        </Checkbox>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {error ? <ResourceRowError message={error} /> : null}
            </>
          )}
        </ModalBody>

        <ModalFooter className="border-t border-foreground/[0.06] px-6 py-3">
          <Button
            variant="flat"
            radius="md"
            size="sm"
            onPress={handleClose}
            isDisabled={sending}
          >
            {results ? "Done" : "Cancel"}
          </Button>
          {!results ? (
            <Button
              color="primary"
              variant="solid"
              radius="md"
              size="sm"
              onPress={() => void handleSubmit()}
              isDisabled={!canSubmit}
              startContent={sending ? <Spinner size="sm" /> : null}
            >
              {sending ? "Sending…" : "Send invite"}
            </Button>
          ) : null}
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
