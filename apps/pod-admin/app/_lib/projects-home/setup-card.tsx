"use client";

/**
 * "Get set up": the first-day card, under Home's search pill, for whoever has
 * a step left (founder, 29 Dec 2026, prototype shots s-first*.png). ONE list,
 * in any order; the current step alone has the filled button and "Later".
 * Whose list, and when there is none, is `setup-model.ts`'s; `use-setup.ts`
 * reads the pod and writes. Tools and ready-made spaces open the Marketplace
 * over the page; your AI and your access open their own page.
 */

import { Button } from "@heroui/react";
import { Check, CircleCheck, Minus } from "lucide-react";
import Link from "next/link";
import { useRef } from "react";

import { navHref } from "../../../lib/console-nav";
import { useT } from "../../../lib/i18n/locale-provider";
import {
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../(admin)/components/resource-row";
import { OpensMarketplace } from "../../(admin)/marketplace/_lib/marketplace-link";
import { startStepHref } from "../../start/_lib/start-model";
import { PROJECTS_HOME_CATALOGS } from "./copy";
import type { SetupStep, SetupStepId } from "./setup-model";
import type { Setup } from "./use-setup";

const BOX =
  "overflow-hidden rounded-2xl bg-foreground/[0.04] ring-1 ring-inset ring-foreground/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";

/** What the Marketplace opens narrowed to, for the steps an install settles. */
const INSTALLS = { tools: "capability", projects: "template" } as const;
const installsFor = (id: SetupStepId) =>
  id === "tools" || id === "projects" ? INSTALLS[id] : null;

/** `journey`: the owner's start pages, which close once every step is settled. */
function stepHref(id: SetupStepId, journey: boolean): string {
  if (installsFor(id)) return navHref("marketplace");
  if (!journey) return `/welcome?step=${id}`;
  return startStepHref(
    id === "intent" ? "start:intent" : `start:${id as "ai" | "access"}`
  );
}

export function SetupCard({ setup }: { setup: Setup }) {
  const t = useT(PROJECTS_HOME_CATALOGS);
  const { view } = setup;
  const box = useRef<HTMLElement>(null);
  // The pressed button leaves with its step: keep the keyboard on the card.
  const later = async (id: SetupStepId) => {
    await setup.later(id);
    box.current?.focus();
  };

  if (view.kind === "none") return null;
  if (view.kind === "failed") {
    return (
      <section aria-label={t("setup.title")} className={BOX}>
        <ResourceRowError
          message={t("setup.failed")}
          onRetry={setup.retry}
          retrying={setup.retrying}
        />
      </section>
    );
  }
  const saveError = setup.saveFailed && (
    <p role="alert" className="px-5 pb-3 type-meta text-status-down">
      {t("setup.saveFailed")}
    </p>
  );
  if (view.kind === "finished") {
    return (
      <section
        ref={box}
        tabIndex={-1}
        aria-label={t("setup.title")}
        className={BOX}
      >
        <div className="flex flex-wrap items-center gap-3 px-5 py-4">
          {view.later.length > 0 ? (
            <h2 className="min-w-0 flex-1 type-row-title font-medium tracking-tight text-foreground">
              {t("setup.title")}
            </h2>
          ) : (
            <p
              role="status"
              className="flex min-w-0 flex-1 items-center gap-2 type-caption font-medium text-foreground"
            >
              <CircleCheck
                className="h-4 w-4 shrink-0 text-status-healthy"
                aria-hidden
              />
              {t(setup.keptOnPod ? "setup.finished" : "setup.finished.here")}
            </p>
          )}
          <Button
            size="sm"
            variant="flat"
            radius="md"
            isLoading={setup.saving}
            onPress={() => void setup.close()}
          >
            {t("setup.close")}
          </Button>
        </div>
        {saveError}
        {view.later.length > 0 && (
          <ul className="divide-y divide-foreground/[0.05] border-t border-foreground/[0.05]">
            {view.later.map((id) => (
              <StepRow
                key={id}
                step={{ id, state: "later" }}
                current={false}
                setup={setup}
              />
            ))}
          </ul>
        )}
      </section>
    );
  }

  const steps = view.kind === "steps" ? view.steps : null;
  return (
    <section
      ref={box}
      tabIndex={-1}
      aria-label={t("setup.title")}
      className={BOX}
    >
      <div className="flex min-h-12 flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3">
        <h2 className="type-row-title font-medium tracking-tight text-foreground">
          {t("setup.title")}
        </h2>
        {view.kind === "steps" && view.steps.length > 1 && (
          <Progress n={view.settled} of={view.steps.length} />
        )}
      </div>
      {saveError}
      <div className="border-t border-foreground/[0.05]">
        {steps === null || view.kind !== "steps" ? (
          <ResourceRowSkeleton count={4} />
        ) : (
          <ul className="divide-y divide-foreground/[0.05]">
            {steps.map((step) => (
              <StepRow
                key={step.id}
                step={step}
                current={view.current === step.id}
                setup={setup}
                onLater={() => void later(step.id)}
              />
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

function Progress({ n, of }: { n: number; of: number }) {
  const t = useT(PROJECTS_HOME_CATALOGS);
  return (
    <>
      <div className="flex w-24 gap-1" aria-hidden>
        {Array.from({ length: of }, (_, i) => (
          <span
            key={i}
            className={`h-1 flex-1 rounded-full ${
              i < n ? "bg-foreground/70" : "bg-foreground/[0.12]"
            }`}
          />
        ))}
      </div>
      <span className="type-meta tabular-nums text-foreground/65">
        {t("setup.progress", { n, of })}
      </span>
    </>
  );
}

function StepMark({ state }: { state: SetupStep["state"] }) {
  const done = state === "done";
  return (
    <span
      aria-hidden
      className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full ring-1 ring-inset ${
        done
          ? "bg-primary text-primary-foreground ring-primary"
          : "text-foreground/65 ring-foreground/40"
      }`}
    >
      {done && <Check className="h-3 w-3" strokeWidth={3} />}
      {state === "later" && <Minus className="h-3 w-3" />}
    </span>
  );
}

function StepRow({
  step,
  current,
  setup,
  onLater,
}: {
  step: SetupStep;
  current: boolean;
  setup: Setup;
  onLater?: () => void;
}) {
  const t = useT(PROJECTS_HOME_CATALOGS);
  const { id, state } = step;
  const title = t(`setup.${id}.title`);
  const line =
    state === "failed"
      ? t("setup.stepFailed")
      : state === "later"
        ? t("setup.setAside")
        : t(`setup.${id}.line`);
  // The first question has its own "Skip" on its page; a person's own skip
  // only sets aside a step the pod could read.
  const canLater =
    current && id !== "intent" && (setup.owner || state === "open");
  return (
    <li
      data-setup-step={id}
      data-state={state}
      className="flex min-h-14 flex-wrap items-center gap-3 px-5 py-3"
    >
      <StepMark state={state} />
      <span className="flex min-w-0 flex-1 basis-48 flex-col">
        <span
          className={`type-caption font-medium ${
            state === "done" ? "text-foreground/65" : "text-foreground"
          }`}
        >
          {title}
        </span>
        {state !== "done" && (
          <span className="type-meta text-foreground/65">{line}</span>
        )}
      </span>
      {/* One group: on a phone the buttons go to the next line together. */}
      <span className="ml-auto flex shrink-0 items-center gap-1">
        {state === "done" ? (
          <span className="type-meta text-foreground/65">
            {t("setup.done")}
          </span>
        ) : state === "failed" ? (
          <Button
            size="sm"
            variant="flat"
            radius="md"
            isLoading={setup.retrying}
            aria-label={`${t("setup.retry")}: ${title}`}
            onPress={setup.retry}
          >
            {t("setup.retry")}
          </Button>
        ) : state === "checking" ? null : (
          <StepButton id={id} title={title} lead={current} setup={setup} />
        )}
        {canLater && (
          <Button
            size="sm"
            variant="light"
            radius="md"
            isDisabled={setup.saving}
            aria-label={`${t("setup.later")}: ${title}`}
            onPress={onLater}
          >
            {t("setup.later")}
          </Button>
        )}
      </span>
    </li>
  );
}

function StepButton({
  id,
  title,
  lead,
  setup,
}: {
  id: SetupStepId;
  title: string;
  lead: boolean;
  setup: Setup;
}) {
  const t = useT(PROJECTS_HOME_CATALOGS);
  const label = t(`setup.${id}.action`);
  const look = {
    size: "sm",
    radius: "md",
    color: lead ? "primary" : "default",
    variant: lead ? "solid" : "light",
    "aria-label": `${label}: ${title}`,
  } as const;
  const kind = installsFor(id);
  const door = (
    <Button
      {...look}
      as={Link}
      href={stepHref(id, setup.owner && setup.view.kind === "steps")}
      prefetch={false}
    >
      {label}
    </Button>
  );
  if (!kind) return door;
  return (
    <OpensMarketplace
      request={() => ({
        filter: { kind },
        // Only for what the pod installed, never for a request sent.
        onInstalled: () => void setup.installed(id),
      })}
    >
      {door}
    </OpensMarketplace>
  );
}
