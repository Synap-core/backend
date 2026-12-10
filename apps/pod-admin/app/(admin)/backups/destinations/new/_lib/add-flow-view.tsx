"use client";

/**
 * Backups › Add a destination, drawn (ui-design 59dd5907 variant A rev. 2):
 * "This screen asks ONE question at a time so a pod owner can add a place
 * for copies." An island of one step; one filled button per step; every step
 * from 2 on names the destination in its heading. Pure of the reads: the
 * page (`../page.tsx`) holds the draft and calls the doors.
 *
 * Only what works end to end today is a choice (a storage provider, the
 * person's own backup server); a computer or another disk is a quiet line,
 * never a dead choice.
 */
import {
  Button,
  Input,
  Radio,
  RadioGroup,
  Select,
  SelectItem,
} from "@heroui/react";
import Link from "next/link";
import type { ReactNode } from "react";
import { useT } from "../../../../../../lib/i18n/locale-provider";
import { PageShell } from "../../../../components/page-header";
import { ADD_DESTINATION_CATALOGS } from "./copy";
import {
  BACKUPS_HREF,
  PROVIDERS,
  SETTINGS_HREF,
  type CopyState,
  type Draft,
  type Kind,
  type ProviderKey,
  type TestAnswer,
} from "./add-flow-model";

export type TestState =
  | { kind: "running" }
  | { kind: "done"; answer: TestAnswer }
  | { kind: "error" };

export type FlowState =
  | { step: "where"; vault: boolean }
  | { step: "details" }
  | {
      step: "test";
      test: TestState;
      adding: boolean;
      /** Adding failed: nothing was saved. */
      addFailed: boolean;
    }
  | {
      step: "copy";
      copy: CopyState;
      detail: string | null;
      /** Added, but the run-now request could not be written. */
      requestFailed: boolean;
    };

export interface FlowHandlers {
  onKind(kind: Kind): void;
  onContinue(): void;
  onBack(): void;
  onDraft(patch: Partial<Draft>): void;
  onProvider(p: ProviderKey): void;
  onTest(): void;
  onCopy(): void;
}

function Island({
  n,
  title,
  children,
  actions,
}: {
  n: number;
  title: string;
  children: ReactNode;
  actions: ReactNode;
}) {
  const t = useT(ADD_DESTINATION_CATALOGS);
  return (
    <section
      aria-labelledby="add-destination-title"
      className="mx-auto flex w-full max-w-[460px] flex-col gap-4 rounded-lg border border-default-200 p-5"
    >
      <p className="text-[12px] text-foreground/60">{t("step", { n })}</p>
      <h1
        id="add-destination-title"
        className="font-heading text-[20px] font-medium text-foreground"
      >
        {title}
      </h1>
      {children}
      <div className="flex flex-wrap justify-end gap-2">{actions}</div>
    </section>
  );
}

function CancelLink() {
  const t = useT(ADD_DESTINATION_CATALOGS);
  return (
    <Button as={Link} href={SETTINGS_HREF} variant="light">
      {t("cancel")}
    </Button>
  );
}

export function AddFlowView({
  state,
  draft,
  canTest,
  handlers,
}: {
  state: FlowState;
  draft: Draft;
  canTest: boolean;
  handlers: FlowHandlers;
}) {
  const t = useT(ADD_DESTINATION_CATALOGS);
  const name = draft.name.trim();
  const titleOf = () =>
    name
      ? t("details.title", { name })
      : draft.kind === "rest"
        ? t("details.title.rest")
        : t("details.title.s3");
  return (
    <PageShell>
      {state.step === "where" ? (
        <Island
          n={1}
          title={t("where.title")}
          actions={
            <>
              <CancelLink />
              <Button
                color="primary"
                isDisabled={!draft.kind}
                onPress={handlers.onContinue}
              >
                {t("continue")}
              </Button>
            </>
          }
        >
          {state.vault && (
            <p className="flex flex-wrap items-center gap-2 text-[13px] text-foreground/75">
              {t("where.vault")}
              <Link
                href={BACKUPS_HREF}
                className="text-primary hover:underline"
              >
                {t("where.vault.open")}
              </Link>
            </p>
          )}
          <RadioGroup
            aria-label={t("where.title")}
            value={draft.kind ?? ""}
            onValueChange={(v) => handlers.onKind(v as Kind)}
          >
            <Radio value="s3" description={t("where.s3.hint")}>
              {t("where.s3")}
            </Radio>
            <Radio value="rest" description={t("where.rest.hint")}>
              {t("where.rest")}
            </Radio>
          </RadioGroup>
          <p className="text-[12px] text-foreground/60">{t("where.later")}</p>
        </Island>
      ) : state.step === "details" ? (
        <Island
          n={2}
          title={titleOf()}
          actions={
            <>
              <Button variant="light" onPress={handlers.onBack}>
                {t("back")}
              </Button>
              <CancelLink />
              <Button
                color="primary"
                isDisabled={!canTest}
                onPress={handlers.onTest}
              >
                {t("test.do")}
              </Button>
            </>
          }
        >
          <Input
            label={t("field.name")}
            description={t("field.name.hint")}
            value={draft.name}
            onValueChange={(v) => handlers.onDraft({ name: v })}
            maxLength={80}
          />
          {draft.kind === "s3" ? (
            <>
              <Select
                label={t("field.provider")}
                selectedKeys={[draft.provider]}
                onSelectionChange={(keys) => {
                  const k = Array.from(keys as Set<string>)[0];
                  const p = PROVIDERS.find((x) => x.key === k);
                  if (p) handlers.onProvider(p.key);
                }}
              >
                {PROVIDERS.map((p) => (
                  <SelectItem key={p.key}>{p.name || "S3"}</SelectItem>
                ))}
              </Select>
              <Input
                label={t("field.endpoint")}
                description={t("field.endpoint.hint")}
                placeholder={
                  PROVIDERS.find((p) => p.key === draft.provider)?.endpoint
                }
                value={draft.endpoint}
                onValueChange={(v) => handlers.onDraft({ endpoint: v })}
              />
              <Input
                label={t("field.bucket")}
                value={draft.bucket}
                onValueChange={(v) => handlers.onDraft({ bucket: v })}
              />
              <Input
                label={t("field.accessKey")}
                value={draft.accessKeyId}
                onValueChange={(v) => handlers.onDraft({ accessKeyId: v })}
                autoComplete="off"
              />
              <Input
                label={t("field.secretKey")}
                description={t("field.secretKey.hint")}
                type="password"
                value={draft.secretAccessKey}
                onValueChange={(v) => handlers.onDraft({ secretAccessKey: v })}
                autoComplete="off"
              />
            </>
          ) : (
            <>
              <Input
                label={t("field.url")}
                description={t("field.url.hint")}
                value={draft.url}
                onValueChange={(v) => handlers.onDraft({ url: v })}
              />
              <Input
                label={t("field.username")}
                value={draft.username}
                onValueChange={(v) => handlers.onDraft({ username: v })}
                autoComplete="off"
              />
              <Input
                label={t("field.password")}
                description={t("field.password.hint")}
                type="password"
                value={draft.password}
                onValueChange={(v) => handlers.onDraft({ password: v })}
                autoComplete="off"
              />
            </>
          )}
        </Island>
      ) : state.step === "test" ? (
        <TestStep state={state} name={name} handlers={handlers} />
      ) : (
        <Island
          n={4}
          title={t("copy.title", { name })}
          actions={
            <>
              <Button as={Link} href={BACKUPS_HREF} variant="light">
                {t("copy.back")}
              </Button>
              <Button as={Link} href={SETTINGS_HREF} color="primary">
                {t("copy.open", { name })}
              </Button>
            </>
          }
        >
          <p role="status" className="text-[13px]">
            {state.requestFailed
              ? t("add.copyFailed", { name })
              : state.copy === "done"
                ? t("copy.done")
                : state.copy === "failed"
                  ? t("copy.failed", { detail: state.detail ?? "" })
                  : state.copy === "unknown"
                    ? t("copy.unknown")
                    : t("copy.running")}
          </p>
        </Island>
      )}
    </PageShell>
  );
}

function TestStep({
  state,
  name,
  handlers,
}: {
  state: Extract<FlowState, { step: "test" }>;
  name: string;
  handlers: FlowHandlers;
}) {
  const t = useT(ADD_DESTINATION_CATALOGS);
  const answer = state.test.kind === "done" ? state.test.answer : null;
  const passed = answer?.passed === true;
  const title =
    state.test.kind === "running"
      ? t("test.running", { name })
      : passed
        ? t("test.passed", { name })
        : t("test.failed", { name });
  const stepWords = (step: string, ok: boolean) => {
    if (step === "reach")
      return ok
        ? t("test.step.reach", { name })
        : t("test.step.reach.no", { name });
    if (step === "write")
      return ok ? t("test.step.write") : t("test.step.write.no");
    if (step === "read")
      return ok ? t("test.step.read") : t("test.step.read.no");
    return t("test.step.delete");
  };
  return (
    <Island
      n={3}
      title={title}
      actions={
        <>
          <Button variant="light" onPress={handlers.onBack}>
            {t("back")}
          </Button>
          <CancelLink />
          {passed ? (
            <Button
              color="primary"
              isLoading={state.adding}
              onPress={handlers.onCopy}
            >
              {t("test.copy")}
            </Button>
          ) : (
            <Button
              color="primary"
              isLoading={state.test.kind === "running"}
              isDisabled={state.test.kind === "running"}
              onPress={handlers.onTest}
            >
              {t("test.again")}
            </Button>
          )}
        </>
      }
    >
      {state.test.kind === "error" && (
        <p role="alert" className="text-[13px]">
          {t("test.error")}
        </p>
      )}
      {answer && (
        <ul className="flex flex-col gap-1 text-[13px]">
          {answer.steps
            // A delete that did not work is the safe case: not listed.
            .filter((s) => s.step !== "delete" || s.ok)
            .map((s) => (
              <li key={s.step} className="flex flex-col">
                <span>
                  <span aria-hidden>
                    {s.step === "delete" ? "! " : s.ok ? "✓ " : "✗ "}
                  </span>
                  {stepWords(s.step, s.ok)}
                </span>
                {!s.ok && s.detail && (
                  <span className="text-[12px] text-foreground/65">
                    “{s.detail}”
                  </span>
                )}
              </li>
            ))}
        </ul>
      )}
      {answer?.canDelete && (
        <div className="flex flex-col gap-0.5 rounded-lg border border-warning/40 p-3">
          <strong className="text-[13px]">{t("test.delete.title")}</strong>
          <span className="text-[12.5px] text-foreground/75">
            {t("test.delete.body")}
          </span>
        </div>
      )}
      {answer && !passed && (
        <p className="text-[12.5px] text-foreground/65">
          {t("test.failed.body")}
        </p>
      )}
      {state.addFailed && (
        <p role="alert" className="text-[13px]">
          {t("add.failed", { name })}
        </p>
      )}
    </Island>
  );
}
