"use client";

/**
 * "Install on a computer" — the marketplace page's half of the one install
 * flow of a tool (decision 8023c577; D1: drawn in pod admin). In order, on
 * one card, no wizard:
 *
 *   1. Which computer: the person's computers from the pod
 *      (`computerChoices`), a computer that cannot take it disabled with its
 *      why, one where it is installed already marked with its state.
 *   2. Its settings: the declaration's form (`ToolSettingsForm`), prefilled
 *      with the defaults, or with what that computer keeps.
 *   3. Before it installs: what it installs on that computer's system, the
 *      folders, the login item, the steps after (`ToolConsent`).
 *   4. Install (or Save its settings, when it is there already): one call,
 *      `installations.request`. A person's ask applies; the pod's problems
 *      come back under each field.
 *
 * Nothing is saved on this page before the press; the answer is read, never
 * the absence of an error.
 */

import { Button, Radio, RadioGroup } from "@heroui/react";
import { ArrowRight, CheckCircle2, CircleAlert, Clock } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { trpc } from "../../../lib/trpc";
import { navHref } from "../../../lib/console-nav";
import { readableError } from "../../../lib/format";
import { redirectToLoginIfUnauthorized } from "../../../lib/auth-redirect";
import { useRequestInstallation } from "../presence/use-sensitive-actions";
import { useT } from "../../../lib/i18n/locale-provider";
import { SectionCard } from "../../(admin)/components/section-card";
import { machinePill } from "../../(admin)/components/status-tone";
import { ErrorNote, errorDetail } from "../copy-button";
import { ToolConsent } from "./consent";
import { en, fr } from "./copy";
import {
  afterAnswer,
  initialDraft,
  settingsToSend,
  type Draft,
  type RequestAnswer,
  type ToolPlacement,
} from "./model";
import { ToolSettingsForm } from "./settings-form";

const CATALOGS = { en, fr };

const FOCUS_RING =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";

/** A computer's own page for its person. */
export const myComputerHref = (id: string) =>
  `/my-devices/${encodeURIComponent(id)}`;

/**
 * The section, read from `installations.forCapability`. Draws nothing for a
 * capability with nothing to install on a computer (the pod's answer `null`).
 */
export function InstallOnComputer({
  capabilityKey,
}: {
  capabilityKey: string;
}) {
  const t = useT(CATALOGS);
  const placement = trpc.installations.forCapability.useQuery(
    { capabilityKey },
    { retry: false, staleTime: 30_000 }
  );
  if (placement.isLoading)
    return (
      <SectionCard title={t("install.title")}>
        <div className="h-16 rounded-lg bg-foreground/[0.05] shimmer-pulse" />
      </SectionCard>
    );
  if (placement.error)
    return (
      <SectionCard title={t("install.title")}>
        <div className="flex flex-col gap-2">
          <ErrorNote
            message={t("install.loadFailed")}
            detail={errorDetail(placement.error)}
          />
          <Button
            size="sm"
            radius="md"
            variant="flat"
            className="w-fit"
            onPress={() => void placement.refetch()}
          >
            {t("retry")}
          </Button>
        </div>
      </SectionCard>
    );
  if (!placement.data) return null;
  return <Installer placement={placement.data} />;
}

type Outcome =
  | { kind: "idle" }
  | {
      kind: "answered";
      answer: RequestAnswer;
      computerName: string;
      computerId: string;
    }
  | { kind: "failed"; message: string; detail: string };

export function Installer({ placement }: { placement: ToolPlacement }) {
  const t = useT(CATALOGS);
  const utils = trpc.useUtils();
  // A sensitive action (founder, 6 Dec 2026): proved with the person's
  // passkey up front, through the one presence door.
  const request = useRequestInstallation();
  const firstFit = placement.computers.find((c) => c.canInstall !== false);
  const [computerId, setComputerId] = useState<string | null>(
    placement.computers.length === 1 && firstFit ? firstFit.id : null
  );
  const computer = placement.computers.find((c) => c.id === computerId) ?? null;
  const installed =
    placement.installations.find((i) => i.computerId === computerId) ?? null;
  const decl = placement.settings;
  const startDraft = useMemo(
    () => (decl ? initialDraft(decl, installed?.settings ?? null) : {}),
    [decl, installed]
  );
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const draft = (computerId && drafts[computerId]) || startDraft;
  const [outcome, setOutcome] = useState<Outcome>({ kind: "idle" });
  const [edited, setEdited] = useState<ReadonlySet<string>>(new Set());

  if (placement.computers.length === 0)
    return (
      <SectionCard title={t("install.title")}>
        <div className="flex flex-col gap-2">
          <p className="text-[12.5px] text-foreground/75">
            {t("install.noComputers")}
          </p>
          <Link
            href="/my-devices"
            className={`inline-flex w-fit items-center gap-1.5 rounded-sm text-[12.5px] font-medium text-primary hover:underline ${FOCUS_RING}`}
          >
            {t("install.openComputers")} <ArrowRight size={13} />
          </Link>
        </div>
      </SectionCard>
    );

  const toSend = decl
    ? settingsToSend(decl, draft, startDraft, installed?.settings ?? null)
    : {};
  // A live installation's settings change by an update; a failed one is
  // asked again as an install (a repair at its approved version).
  const action: "install" | "update" =
    installed && installed.status !== "failed" ? "update" : "install";
  const nothingChanged =
    action === "update" && Object.keys(toSend).length === 0;
  const pending = request.isPending;
  const blocked =
    !computer ||
    computer.canInstall === false ||
    !!placement.settingsProblem ||
    !!placement.consent.problem ||
    nothingChanged;
  const answer = outcome.kind === "answered" ? outcome.answer : null;
  // A field the person edited since the pod's refusal no longer shows it.
  const problems =
    answer?.status === "refused" && answer.code === "INVALID_SETTINGS"
      ? answer.problems.filter((p) => !p.key || !edited.has(p.key))
      : [];

  async function submit() {
    if (!computer) return;
    try {
      const out = await request.mutateAsync({
        capabilityKey: placement.capabilityKey,
        computerId: computer.id,
        action,
        definitionDigest: placement.definitionDigest,
        ...(decl ? { settings: toSend } : {}),
      });
      setEdited(new Set());
      setOutcome({
        kind: "answered",
        answer: out,
        computerName: computer.name,
        computerId: computer.id,
      });
      const { reload } = afterAnswer(out);
      void Promise.all(
        reload.map((r) =>
          r === "installations"
            ? utils.installations.invalidate()
            : r === "marketplace"
              ? utils.marketplace.get.invalidate()
              : utils.capabilities.invalidate()
        )
      );
    } catch (err) {
      // An expired sign-in goes to the sign-in page, as on every page.
      if (
        redirectToLoginIfUnauthorized(
          err as { data?: { code?: string | null } | null }
        )
      )
        return;
      setOutcome({
        kind: "failed",
        message: readableError(errorDetail(err)) ?? t("install.failed"),
        detail: errorDetail(err),
      });
    }
  }

  if (answer && answer.status !== "refused" && outcome.kind === "answered")
    return (
      <Done
        answer={answer}
        computerName={outcome.computerName}
        computerId={outcome.computerId}
        wasInstalled={action === "update"}
      />
    );

  return (
    <SectionCard title={t("install.title")} hint={t("install.hint")}>
      <div className="flex flex-col gap-4">
        <RadioGroup
          label={t("install.pick")}
          size="sm"
          value={computerId}
          isDisabled={pending}
          onValueChange={(v) => {
            setComputerId(v);
            setOutcome({ kind: "idle" });
          }}
        >
          {placement.computers.map((c) => {
            const there = placement.installations.find(
              (i) => i.computerId === c.id
            );
            const mark = there
              ? machinePill("installation", there.status)
              : null;
            return (
              <Radio
                key={c.id}
                value={c.id}
                isDisabled={c.canInstall === false}
                description={[
                  c.system,
                  mark
                    ? t("install.installedThere", { status: mark.label })
                    : null,
                  c.why ?? null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              >
                {c.name}
              </Radio>
            );
          })}
        </RadioGroup>

        {computer && computer.canInstall !== false && (
          <>
            <div className="flex flex-col gap-2 border-t border-foreground/[0.07] pt-3">
              <p className="text-[12.5px] font-medium text-foreground">
                {t("install.settingsTitle")}
              </p>
              {placement.settingsProblem ? (
                <p role="alert" className="text-[12.5px] text-status-down">
                  {t("install.settingsBroken", {
                    problem: placement.settingsProblem,
                  })}
                </p>
              ) : decl ? (
                <ToolSettingsForm
                  declaration={decl}
                  draft={draft}
                  onChange={(key, value) => {
                    setDrafts((prev) => ({
                      ...prev,
                      [computer.id]: { ...draft, [key]: value },
                    }));
                    setEdited((prev) => new Set(prev).add(key));
                  }}
                  problems={problems}
                  firstInstall={!installed}
                  consent={placement.consent}
                  targets={placement.locationTargets ?? null}
                  computerId={computer.id}
                  isDisabled={pending}
                />
              ) : (
                <p className="text-[12.5px] text-foreground/65">
                  {t("install.noSettings")}
                </p>
              )}
            </div>
            <div className="flex flex-col gap-2 rounded-lg bg-foreground/[0.03] p-3 ring-1 ring-inset ring-foreground/10">
              <p className="text-[12.5px] font-medium text-foreground">
                {t("consent.title", { computer: computer.name })}
              </p>
              <ToolConsent
                consent={placement.consent}
                os={computer.os}
                computerName={computer.name}
                draft={draft}
              />
            </div>
          </>
        )}

        {answer?.status === "refused" && (
          <div
            role="alert"
            className="flex items-start gap-2 text-[12.5px] text-status-down"
          >
            <CircleAlert size={14} className="mt-0.5 shrink-0" />
            <span>
              {(() => {
                const { say } = afterAnswer(answer);
                return say === "fixFields"
                  ? t("install.fixFields")
                  : say === "changed"
                    ? t("install.changed")
                    : say === "addedNotInstalled"
                      ? t("install.addedNotInstalled", {
                          computer:
                            outcome.kind === "answered"
                              ? outcome.computerName
                              : "",
                          error: answer.error,
                        })
                      : `${t("install.refused")} ${answer.error}`;
              })()}
            </span>
          </div>
        )}
        {outcome.kind === "failed" && (
          <ErrorNote message={outcome.message} detail={outcome.detail} />
        )}

        {/* Installed already with nothing to set: no act here (its acts are
            on the computer's page). */}
        {!(action === "update" && !decl) && (
          <div className="flex flex-wrap items-center gap-2 border-t border-foreground/[0.07] pt-3">
            <Button
              size="sm"
              radius="md"
              color="primary"
              isDisabled={blocked || pending}
              isLoading={pending}
              onPress={() => void submit()}
            >
              {computer
                ? t(
                    action === "update"
                      ? "install.saveAction"
                      : "install.action",
                    {
                      computer: computer.name,
                    }
                  )
                : t("install.title")}
            </Button>
          </div>
        )}
      </div>
    </SectionCard>
  );
}

function Done({
  answer,
  computerName,
  computerId,
  wasInstalled,
}: {
  answer: Exclude<RequestAnswer, { status: "refused" }>;
  computerName: string;
  computerId: string;
  wasInstalled: boolean;
}) {
  const t = useT(CATALOGS);
  const proposed = answer.status === "proposed";
  return (
    <SectionCard title={t("install.title")}>
      <div className="flex items-start gap-2.5">
        {proposed ? (
          <Clock size={15} className="mt-0.5 shrink-0 text-status-stale" />
        ) : (
          <CheckCircle2
            size={15}
            className="mt-0.5 shrink-0 text-status-healthy"
          />
        )}
        <div className="flex flex-col gap-2">
          <p className="text-[12.5px] leading-relaxed text-foreground/75">
            {proposed
              ? t("install.proposed")
              : answer.addedToPod
                ? t("install.doneAdded", { computer: computerName })
                : t(wasInstalled ? "install.saved" : "install.done", {
                    computer: computerName,
                  })}
          </p>
          {proposed ? (
            <Link
              href={navHref("review", { focus: answer.proposalId })}
              className={`inline-flex w-fit items-center gap-1.5 rounded-sm text-[12.5px] font-medium text-primary hover:underline ${FOCUS_RING}`}
            >
              {t("install.openReview")} <ArrowRight size={13} />
            </Link>
          ) : (
            <Link
              href={myComputerHref(computerId)}
              className={`inline-flex w-fit items-center gap-1.5 rounded-sm text-[12.5px] font-medium text-primary hover:underline ${FOCUS_RING}`}
            >
              {t("install.openComputer", { computer: computerName })}{" "}
              <ArrowRight size={13} />
            </Link>
          )}
        </div>
      </div>
    </SectionCard>
  );
}
