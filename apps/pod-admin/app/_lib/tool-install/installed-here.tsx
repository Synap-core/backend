"use client";

/**
 * "Installed here" — the computer page's half of the one install flow of a
 * tool (decision 8023c577: "health shown in Synap"). What the pod installed
 * on THIS computer (`installations.list`), each with:
 *
 *   - its state as a mark: its lifecycle while it is not installed, else its
 *     health when not ok, else the tool's own pause (nothing when all is
 *     well) — words and tones from the vocabulary and the status doors;
 *   - what needs the person first: the pod's word on an ask that needs them
 *     (`statusDetail`: a pod-filed install missing a setting says what to
 *     fill), why it is not healthy, the tool's own state ("Stopped: only
 *     2.8 GB free", "Paused: turned off by you"), a post-install block the
 *     pod cannot read;
 *   - its acts: Change settings (the same form as the install, prefilled;
 *     an update that sends only what changed), Check, Remove;
 *   - the steps to finish it, once installed, as a card.
 *
 * Only the computer's person sees its installations (the pod's owner floor),
 * so a pod admin on someone else's computer is told so, never shown an empty
 * list. A failed read is said with Retry; an empty one invites a tool.
 * No polling: the acts invalidate what they changed.
 */

import { Button, addToast } from "@heroui/react";
import { ArrowRight, CheckCircle2, CircleAlert, Package } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import {
  humanizeToken,
  resolveStatusLabel,
} from "@synap-core/types/vocabulary";
import { trpc } from "../../../lib/trpc";
import { readableError } from "../../../lib/format";
import { useT } from "../../../lib/i18n/locale-provider";
import { redirectToLoginIfUnauthorized } from "../../../lib/auth-redirect";
import { publisherExit } from "../../../lib/open-in";
import { ExitLink } from "../../../lib/exit-link";
import { SectionCard } from "../../(admin)/components/section-card";
import { StatusPill } from "../../(admin)/components/status-pill";
import {
  machinePill,
  statusPillFor,
} from "../../(admin)/components/status-tone";
import {
  ResourceRowEmpty,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../(admin)/components/resource-row";
import { ConfirmModal } from "../../(admin)/components/confirm-modal";
import { FormModal } from "../../(admin)/components/form-modal";
import { catalogDetailHref } from "../../(admin)/marketplace/_lib/catalog-model";
import { en, fr } from "./copy";
import {
  INSTALLED_PREVIEW,
  initialDraft,
  installationMarkToken,
  installationNotes,
  settingsToSend,
  versionOf,
  type Draft,
  type InstallationRow,
  type SettingsProblem,
} from "./model";
import { ToolSettingsForm } from "./settings-form";
import { useRequestInstallation } from "../presence/use-sensitive-actions";
import { OpensMarketplace } from "../../(admin)/marketplace/_lib/marketplace-link";
import { getQueryKey } from "@trpc/react-query";

const CATALOGS = { en, fr };

const FOCUS_RING =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";

/** A capability as a person reads it, from its catalog key. */
/**
 * A capability's name as the pod lists it (`installations.list` reads it
 * off the capability on the pod), else its catalog key in words when the
 * pod no longer has it.
 */
export const capabilityName = (row: {
  capabilityKey: string;
  capabilityName?: string | null;
}) => row.capabilityName ?? humanizeToken(row.capabilityKey);

/** The installation's one mark, through the status doors; null when all is well. */
export function installationPill(
  row: InstallationRow
): { kind: "healthy" | "stale" | "down" | "unknown"; label: string } | null {
  const token = installationMarkToken(row);
  if (!token) return null;
  if (row.status !== "installed") return machinePill("installation", token);
  return statusPillFor(token);
}

export function InstalledHere({
  computer,
  isOwn,
}: {
  computer: { id: string; name: string };
  /** The viewer is this computer's person (the pod's read is owner-floored). */
  isOwn: boolean;
}) {
  const t = useT(CATALOGS);
  const list = trpc.installations.list.useQuery(
    { computerId: computer.id },
    { enabled: isOwn, retry: false, staleTime: 30_000 }
  );
  if (!isOwn)
    return (
      <SectionCard title={t("here.title")}>
        <ResourceRowEmpty message={t("here.notOwner")} />
      </SectionCard>
    );
  return (
    <InstalledHereBody
      computer={computer}
      isLoading={list.isLoading}
      error={list.error}
      rows={list.data}
      onRetry={() => void list.refetch()}
    />
  );
}

/** The section over a read (split out so each state renders on its own). */
export function InstalledHereBody({
  computer,
  isLoading,
  error,
  rows,
  onRetry,
}: {
  computer: { id: string; name: string };
  isLoading: boolean;
  error: unknown;
  rows: InstallationRow[] | undefined;
  onRetry: () => void;
}) {
  const t = useT(CATALOGS);
  const [showAll, setShowAll] = useState(false);
  const [editing, setEditing] = useState<InstallationRow | null>(null);
  const [removing, setRemoving] = useState<InstallationRow | null>(null);
  const utils = trpc.useUtils();
  // Check and Remove: everyday (founder, 6 Dec 2026), no proof asked.
  const request = trpc.installations.maintain.useMutation();

  async function act(row: InstallationRow, action: "verify" | "remove") {
    try {
      const out = await request.mutateAsync({
        capabilityKey: row.capabilityKey,
        computerId: computer.id,
        action,
      });
      if (out.status === "refused")
        addToast({
          title: t("here.failed"),
          description: readableError(out.error),
          color: "danger",
        });
      else
        addToast({
          title: t(
            action === "verify" ? "here.verifyQueued" : "here.removeQueued",
            {
              computer: computer.name,
            }
          ),
          color: "default",
        });
      await utils.installations.invalidate();
    } catch (err) {
      if (
        redirectToLoginIfUnauthorized(
          err as { data?: { code?: string | null } | null }
        )
      )
        return;
      addToast({
        title: t("here.failed"),
        description: readableError((err as Error).message) ?? undefined,
        color: "danger",
      });
    }
  }

  const all = rows ?? [];
  const shown = showAll ? all : all.slice(0, INSTALLED_PREVIEW);
  const finishing = all.filter(
    (r) => r.status === "installed" && r.postInstall
  );

  return (
    <>
      <SectionCard
        title={t("here.title")}
        count={rows ? rows.length : null}
        actions={
          all.length > INSTALLED_PREVIEW ? (
            <Button
              size="sm"
              radius="md"
              variant="light"
              onPress={() => setShowAll((v) => !v)}
            >
              {showAll
                ? t("here.showFewer")
                : t("here.showAll", { n: all.length })}
            </Button>
          ) : undefined
        }
      >
        {isLoading ? (
          <ResourceRowSkeleton count={2} />
        ) : error ? (
          <ResourceRowError
            message={t("here.loadFailed", { computer: computer.name })}
            onRetry={onRetry}
          />
        ) : all.length === 0 ? (
          <div className="flex flex-col items-center gap-2 py-6">
            <ResourceRowEmpty
              message={t("here.empty", { computer: computer.name })}
            />
            <OpensMarketplace
              request={() => ({
                filter: { kind: "capability" },
                invalidate: [getQueryKey(trpc.installations.list)],
              })}
            >
              <Link
                href="/marketplace"
                className={`inline-flex items-center gap-1.5 rounded-sm type-meta font-medium text-primary hover:underline ${FOCUS_RING}`}
              >
                {t("here.browse")} <ArrowRight size={13} />
              </Link>
            </OpensMarketplace>
          </div>
        ) : (
          <ul className="-mx-2 divide-y divide-foreground/[0.05]">
            {shown.map((row) => (
              <InstallationItem
                key={row.id}
                row={row}
                isPending={request.isPending}
                onEdit={() => setEditing(row)}
                onVerify={() => void act(row, "verify")}
                onRemove={() => setRemoving(row)}
              />
            ))}
          </ul>
        )}
      </SectionCard>
      {finishing.map((row) => (
        <FinishCard key={row.id} row={row} computerName={computer.name} />
      ))}
      {editing && (
        <EditSettings
          row={editing}
          computer={computer}
          onClose={() => setEditing(null)}
        />
      )}
      <ConfirmModal
        isOpen={!!removing}
        onClose={() => setRemoving(null)}
        onConfirm={async () => {
          if (removing) await act(removing, "remove");
          setRemoving(null);
        }}
        title={t("here.removeTitle", {
          name: removing ? capabilityName(removing) : "",
          computer: computer.name,
        })}
        consequence={t("here.removeConsequence", { computer: computer.name })}
        confirmLabel={t("here.remove")}
        isPending={request.isPending}
      />
    </>
  );
}

function InstallationItem({
  row,
  isPending,
  onEdit,
  onVerify,
  onRemove,
}: {
  row: InstallationRow;
  isPending: boolean;
  onEdit: () => void;
  onVerify: () => void;
  onRemove: () => void;
}) {
  const t = useT(CATALOGS);
  const pill = installationPill(row);
  const version = versionOf(row);
  const notes = installationNotes(row);
  const live = row.desiredState === "installed";
  return (
    <li
      className="flex flex-col gap-2 px-3 py-3"
      data-installation={row.capabilityKey}
    >
      <div className="flex flex-wrap items-center gap-2">
        <Package
          size={16}
          className="shrink-0 text-foreground/40"
          aria-hidden
        />
        <Link
          href={catalogDetailHref({
            kind: "capability",
            slug: row.capabilityKey,
            source: "synap",
          })}
          className={`min-w-0 rounded-sm type-caption font-medium text-foreground hover:underline ${FOCUS_RING}`}
        >
          {capabilityName(row)}
        </Link>
        {version && (
          <span className="type-meta text-foreground/65">
            {t("here.version", { version })}
          </span>
        )}
        {pill && <StatusPill kind={pill.kind} label={pill.label} />}
      </div>
      {notes.length > 0 && (
        <ul className="flex flex-col gap-1 pl-6 type-meta">
          {notes.map((n, i) => (
            <li
              key={i}
              className={
                n.kind === "postInstallProblem" ||
                (n.kind === "tool" && n.state === "stopped")
                  ? "text-status-down"
                  : n.kind === "statusDetail"
                    ? "text-foreground"
                    : "text-foreground/70"
              }
            >
              {n.kind === "tool"
                ? n.reason
                  ? t("here.toolState", {
                      state: resolveStatusLabel(n.state),
                      reason: n.reason,
                    })
                  : resolveStatusLabel(n.state)
                : n.kind === "postInstallProblem"
                  ? t("here.postInstallProblem", { problem: n.text })
                  : n.text}
            </li>
          ))}
        </ul>
      )}
      {live && (
        <div className="flex flex-wrap gap-2 pl-6">
          <Button
            size="sm"
            radius="md"
            variant="flat"
            isDisabled={isPending}
            onPress={onEdit}
          >
            {t("here.change")}
          </Button>
          {row.status === "installed" && (
            <Button
              size="sm"
              radius="md"
              variant="light"
              isDisabled={isPending}
              onPress={onVerify}
            >
              {t("here.verify")}
            </Button>
          )}
          <Button
            size="sm"
            radius="md"
            variant="light"
            color="danger"
            isDisabled={isPending}
            onPress={onRemove}
          >
            {t("here.remove")}
          </Button>
        </div>
      )}
    </li>
  );
}

/** The steps the person does once it is installed, as one card per tool. */
export function FinishCard({
  row,
  computerName,
}: {
  row: InstallationRow;
  computerName: string;
}) {
  const t = useT(CATALOGS);
  const steps = row.postInstall;
  if (!steps) return null;
  const exit = steps.url ? publisherExit(steps.url) : null;
  return (
    <SectionCard
      title={t("here.finishTitle", {
        name: capabilityName(row),
        computer: computerName,
      })}
    >
      <div className="flex flex-col gap-2" data-finish={row.capabilityKey}>
        <ol className="flex list-decimal flex-col gap-1 pl-5 type-meta text-foreground/80">
          {steps.steps.map((s, i) => (
            <li key={i}>{s}</li>
          ))}
        </ol>
        {exit && <ExitLink exit={exit} label={t("consent.help")} />}
      </div>
    </SectionCard>
  );
}

/** Change settings: the install's form, prefilled; an update that sends only what changed. */
export function EditSettings({
  row,
  computer,
  onClose,
}: {
  row: InstallationRow;
  computer: { id: string; name: string };
  onClose: () => void;
}) {
  const t = useT(CATALOGS);
  const utils = trpc.useUtils();
  const placement = trpc.installations.forCapability.useQuery(
    { capabilityKey: row.capabilityKey },
    { retry: false, staleTime: 30_000 }
  );
  // Changing a tool's settings is an update: a sensitive action (founder,
  // 6 Dec 2026), proved through the one presence door.
  const request = useRequestInstallation();
  const decl = placement.data?.settings ?? null;
  const start = useMemo(
    () => (decl ? initialDraft(decl, row.settings) : null),
    [decl, row.settings]
  );
  const [edited, setEdited] = useState<Draft | null>(null);
  const draft = edited ?? start;
  const [problems, setProblems] = useState<SettingsProblem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const toSend =
    decl && draft && start
      ? settingsToSend(decl, draft, start, row.settings)
      : {};
  const name = capabilityName(row);

  async function save() {
    setError(null);
    try {
      const out = await request.mutateAsync({
        capabilityKey: row.capabilityKey,
        computerId: computer.id,
        action: "update",
        definitionDigest: placement.data!.definitionDigest,
        settings: toSend,
      });
      if (out.status === "refused") {
        setProblems(out.problems);
        setError(
          out.code === "INVALID_SETTINGS"
            ? t("install.fixFields")
            : out.code === "DEFINITION_CHANGED"
              ? t("install.changed")
              : (readableError(out.error) ?? t("here.failed"))
        );
        // The form reloads with the definition that installs now.
        if (out.code === "DEFINITION_CHANGED")
          void utils.installations.forCapability.invalidate();
        return;
      }
      await utils.installations.invalidate();
      addToast({
        title:
          out.status === "proposed"
            ? t("install.proposed")
            : t("install.saved", { computer: computer.name }),
        color: "default",
      });
      onClose();
    } catch (err) {
      if (
        redirectToLoginIfUnauthorized(
          err as { data?: { code?: string | null } | null }
        )
      )
        return;
      setError(readableError((err as Error).message) ?? t("here.failed"));
    }
  }

  return (
    <FormModal
      title={t("here.editTitle", { name, computer: computer.name })}
      submitLabel={t("here.save")}
      isPending={request.isPending}
      canSubmit={!!decl && Object.keys(toSend).length > 0}
      error={error}
      onSubmit={() => void save()}
      onClose={onClose}
    >
      {placement.isLoading ? (
        <ResourceRowSkeleton count={2} />
      ) : placement.error ? (
        <ResourceRowError
          message={t("here.settingsLoadFailed")}
          onRetry={() => void placement.refetch()}
        />
      ) : placement.data?.settingsProblem ? (
        <p
          role="alert"
          className="flex items-start gap-2 type-meta text-status-down"
        >
          <CircleAlert size={14} className="mt-0.5 shrink-0" />
          {t("install.settingsBroken", {
            problem: placement.data.settingsProblem,
          })}
        </p>
      ) : !decl || !draft ? (
        <p className="flex items-center gap-2 type-meta text-foreground/65">
          <CheckCircle2 size={14} className="shrink-0" />
          {t("here.noSettings")}
        </p>
      ) : (
        <ToolSettingsForm
          declaration={decl}
          draft={draft}
          onChange={(key, value) => {
            setEdited({ ...draft, [key]: value });
            // The pod's refusal of this field is answered by editing it: it
            // stops showing (the next save asks the pod again).
            setProblems((prev) => prev.filter((p) => p.key !== key));
          }}
          problems={problems}
          firstInstall={false}
          consent={placement.data?.consent ?? null}
          targets={placement.data?.locationTargets ?? null}
          computerId={computer.id}
          isDisabled={request.isPending}
        />
      )}
    </FormModal>
  );
}
