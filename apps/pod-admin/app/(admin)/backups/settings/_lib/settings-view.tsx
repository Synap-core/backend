"use client";

/**
 * Backup settings, variant B (ui-design 86437b76; founder 8 Dec 2026):
 * "This screen renders ONE backup plan so a pod owner can change what is
 * copied, where and how often."
 *
 * A card per scope with its controls inline (Database, Files, Settings and
 * secrets), then how long copies are kept, restore tests and quiet hours.
 * One state at a time: loading, read failed, the plan (saving, save failed),
 * and the weakening confirm. At rest: one filled button at most ("Add a copy
 * off this machine", only when copies stay on this server), at most 15
 * controls (counted in settings-view.test.tsx).
 *
 * How long copies are kept and quiet hours are read-only here: the backup
 * loop does not follow them from the plan yet, and a control the host
 * ignores would be a lie.
 */
import {
  Button,
  Chip,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  Radio,
  RadioGroup,
  Select,
  SelectItem,
  Switch,
} from "@heroui/react";
import { X } from "lucide-react";
import Link from "next/link";
import {
  useConsoleLocale,
  useT,
} from "../../../../../lib/i18n/locale-provider";
import { PageHeader, PageShell } from "../../../components/page-header";
import { SectionCard } from "../../../components/section-card";
import { destinationName } from "../../_lib/destination-name";
import { BACKUP_SETTINGS_CATALOGS } from "./copy";
import {
  ADD_PLACE_HREF,
  DRILL_DAYS,
  EVERY_MINUTES,
  copiesStayHere,
  placesUnknown,
  leadMove,
  placesToAdd,
  scopePlaces,
  type Place,
  type Plan,
  type PlanView,
  type Scope,
  type WeakeningMove,
} from "./settings-model";

export interface ConfirmState {
  moves: WeakeningMove[];
  /** The confirmed save will need a sign-in from the last 15 minutes. */
  reauth: boolean;
}

export type SettingsState =
  | { kind: "loading" }
  | { kind: "failed"; reasonCode: string | null }
  | {
      kind: "ready";
      view: PlanView;
      saving: boolean;
      /** The failed save's reasonCode (null: none failed). */
      saveError: string | null | undefined;
      confirm: ConfirmState | null;
      drillOpen: boolean;
    };

export interface SettingsHandlers {
  onRetryRead(): void;
  onRetrySave(): void;
  onConfirm(): void;
  onCancelConfirm(): void;
  onOpenDrill(): void;
  onCloseDrill(): void;
  onPickDrill(days: Plan["drill"]["everyDays"]): void;
  onSetScope(scope: Scope, on: boolean): void;
  onSetEvery(minutes: Plan["database"]["everyMinutes"]): void;
  onRemovePlace(scope: Scope, id: string): void;
  onAddPlace(scope: Scope, id: string): void;
}

export function BackupSettingsView({
  state,
  handlers,
}: {
  state: SettingsState;
  handlers: SettingsHandlers;
}) {
  const t = useT(BACKUP_SETTINGS_CATALOGS);
  return (
    <PageShell>
      <PageHeader
        title={t("title")}
        description={
          <>
            <Link
              href="/backups"
              data-nav="trail"
              className="text-foreground/65 hover:underline"
            >
              {t("trail")}
            </Link>
            {" › "}
            {t("description")}
          </>
        }
      />
      {state.kind === "loading" ? (
        <div
          aria-busy="true"
          className="h-40 rounded-lg bg-foreground/5 shimmer-pulse"
        />
      ) : state.kind === "failed" ? (
        <ReadFailed
          reasonCode={state.reasonCode}
          onRetry={handlers.onRetryRead}
        />
      ) : (
        <Ready state={state} handlers={handlers} />
      )}
    </PageShell>
  );
}

function ReadFailed({
  reasonCode,
  onRetry,
}: {
  reasonCode: string | null;
  onRetry: () => void;
}) {
  const t = useT(BACKUP_SETTINGS_CATALOGS);
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-danger/40 p-4"
    >
      <div className="flex flex-col gap-0.5">
        <strong className="text-[13px]">{t("read.failed")}</strong>
        {reasonCode === "BASE_UNREADABLE" && (
          <span className="text-[12.5px] text-foreground/65">
            {t("error.BASE_UNREADABLE")}
          </span>
        )}
      </div>
      <Button size="sm" variant="bordered" onPress={onRetry}>
        {t("retry")}
      </Button>
    </div>
  );
}

const ERROR_KEYS = {
  UNKNOWN_DESTINATION: "error.UNKNOWN_DESTINATION",
  FILES_NEED_DATABASE: "error.FILES_NEED_DATABASE",
  HOST_WRITE_FAILED: "error.HOST_WRITE_FAILED",
  STORE_WRITE_FAILED: "error.STORE_WRITE_FAILED",
  BASE_UNREADABLE: "error.BASE_UNREADABLE",
} as const;

function Ready({
  state,
  handlers,
}: {
  state: Extract<SettingsState, { kind: "ready" }>;
  handlers: SettingsHandlers;
}) {
  const t = useT(BACKUP_SETTINGS_CATALOGS);
  const { view, saving } = state;
  const here = copiesStayHere(view);
  const errorKey =
    state.saveError && state.saveError in ERROR_KEYS
      ? ERROR_KEYS[state.saveError as keyof typeof ERROR_KEYS]
      : null;
  return (
    <div className="flex flex-col gap-4" aria-busy={saving || undefined}>
      {state.saveError !== null && state.saveError !== undefined && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-danger/40 p-4"
        >
          <div className="flex flex-col gap-0.5">
            <strong className="text-[13px]">{t("save.failed.title")}</strong>
            <span className="text-[12.5px] text-foreground/65">
              {t("save.failed.body")}
              {errorKey ? ` ${t(errorKey)}` : ""}
            </span>
          </div>
          <Button size="sm" variant="bordered" onPress={handlers.onRetrySave}>
            {t("retry")}
          </Button>
        </div>
      )}
      {saving && (
        <p role="status" className="text-[12.5px] text-foreground/65">
          {t("saving")}
        </p>
      )}
      <div className="grid gap-4 md:grid-cols-2">
        <ScopeCard
          scope="database"
          view={view}
          here={here}
          saving={saving}
          handlers={handlers}
        />
        <ScopeCard
          scope="files"
          view={view}
          here={here}
          saving={saving}
          handlers={handlers}
        />
        <SectionCard
          title={t("scope.config")}
          actions={
            <Chip size="sm" variant="flat">
              {t("config.always")}
            </Chip>
          }
        >
          <p className="text-[12.5px] text-foreground/65">{t("config.hint")}</p>
        </SectionCard>
      </div>
      <SectionCard title={t("keep.title")} hint={t("keep.hint")}>
        <p className="text-[13px]">{t("keep.body")}</p>
      </SectionCard>
      <SectionCard
        title={t("drill.title")}
        actions={
          <Button
            size="sm"
            variant="bordered"
            isDisabled={saving}
            onPress={handlers.onOpenDrill}
          >
            {t("drill.change")}
          </Button>
        }
      >
        <p className="text-[13px]">
          {t("drill.body", { days: view.plan.drill.everyDays })}
        </p>
      </SectionCard>
      <SectionCard title={t("quiet.title")}>
        <p className="text-[13px]">{t("quiet.body")}</p>
      </SectionCard>
      <DrillSheet
        open={state.drillOpen}
        value={view.plan.drill.everyDays}
        handlers={handlers}
      />
      <WeakenConfirm
        confirm={state.confirm}
        saving={saving}
        handlers={handlers}
      />
    </div>
  );
}

function ScopeCard({
  scope,
  view,
  here,
  saving,
  handlers,
}: {
  scope: Scope;
  view: PlanView;
  here: boolean;
  saving: boolean;
  handlers: SettingsHandlers;
}) {
  const t = useT(BACKUP_SETTINGS_CATALOGS);
  const locale = useConsoleLocale();
  const title = t(scope === "database" ? "scope.database" : "scope.files");
  const on = view.plan[scope].enabled;
  const places = scopePlaces(view, scope);
  const toAdd = placesToAdd(view, scope);
  return (
    <SectionCard
      title={title}
      actions={
        <Switch
          size="sm"
          isSelected={on}
          isDisabled={saving}
          onValueChange={(v) => handlers.onSetScope(scope, v)}
          aria-label={t("scope.switch", { scope: title })}
        />
      }
    >
      {!on ? (
        <p className="text-[12.5px] text-foreground/65">{t("off.hint")}</p>
      ) : (
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-3">
            <span className="text-[12.5px] text-foreground/65">
              {t("often.label")}
            </span>
            {scope === "database" ? (
              <Select
                size="sm"
                variant="bordered"
                className="max-w-[200px]"
                aria-label={t("often.label")}
                isDisabled={saving}
                selectedKeys={[String(view.plan.database.everyMinutes)]}
                onSelectionChange={(keys) => {
                  const k = Number(Array.from(keys as Set<string>)[0]);
                  const m = EVERY_MINUTES.find((x) => x === k);
                  if (m) handlers.onSetEvery(m);
                }}
              >
                {EVERY_MINUTES.map((m) => (
                  <SelectItem key={String(m)}>
                    {t(`often.${m}` as const)}
                  </SelectItem>
                ))}
              </Select>
            ) : (
              <span className="text-[13px]">{t("often.withDatabase")}</span>
            )}
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="text-[12.5px] text-foreground/65">
              {t("where.label")}
            </span>
            {placesUnknown(view) ? (
              <p className="text-[12.5px]">{t("where.unknown")}</p>
            ) : (
              <div className="flex flex-wrap items-center gap-1.5">
                {here ? (
                  <Chip size="sm" variant="flat">
                    {destinationName(null, locale)}
                  </Chip>
                ) : (
                  places.map((p) => (
                    <PlaceChip
                      key={p.id}
                      place={p}
                      saving={saving}
                      onRemove={() => handlers.onRemovePlace(scope, p.id)}
                    />
                  ))
                )}
                {!here &&
                  (toAdd.length > 0 ? (
                    <Button
                      size="sm"
                      variant="light"
                      isDisabled={saving}
                      onPress={() => handlers.onAddPlace(scope, toAdd[0].id)}
                    >
                      {`+ ${destinationName(toAdd[0], locale)}`}
                    </Button>
                  ) : (
                    <Link
                      href={ADD_PLACE_HREF}
                      className="rounded-md px-2 py-1 text-[12.5px] text-primary hover:underline"
                    >
                      {t("where.add")}
                    </Link>
                  ))}
              </div>
            )}
          </div>
          {here && scope === "database" && (
            <Button
              as={Link}
              href={ADD_PLACE_HREF}
              color="primary"
              size="md"
              className="self-start"
            >
              {t("where.addOffsite")}
            </Button>
          )}
        </div>
      )}
    </SectionCard>
  );
}

function PlaceChip({
  place,
  saving,
  onRemove,
}: {
  place: Place;
  saving: boolean;
  onRemove: () => void;
}) {
  const t = useT(BACKUP_SETTINGS_CATALOGS);
  const label = destinationName(place, useConsoleLocale());
  return (
    <span className="inline-flex items-center gap-0.5 rounded-md bg-default-100 pl-2 text-[12.5px]">
      <span
        title={
          ("display" in place ? place.display : place.repository) ?? undefined
        }
      >
        {label}
      </span>
      <Button
        isIconOnly
        size="sm"
        variant="light"
        isDisabled={saving}
        aria-label={t("where.remove", { place: label })}
        onPress={onRemove}
        className="min-w-7"
      >
        <X size={14} aria-hidden />
      </Button>
    </span>
  );
}

function DrillSheet({
  open,
  value,
  handlers,
}: {
  open: boolean;
  value: Plan["drill"]["everyDays"];
  handlers: SettingsHandlers;
}) {
  const t = useT(BACKUP_SETTINGS_CATALOGS);
  return (
    <Modal isOpen={open} onClose={handlers.onCloseDrill} size="sm">
      <ModalContent>
        <ModalHeader>{t("drill.sheet")}</ModalHeader>
        <ModalBody>
          <RadioGroup
            aria-label={t("drill.sheet")}
            value={String(value)}
            onValueChange={(v) => {
              const d = DRILL_DAYS.find((x) => String(x) === v);
              if (d) handlers.onPickDrill(d);
            }}
          >
            {DRILL_DAYS.map((d) => (
              <Radio key={d} value={String(d)}>
                {t(`drill.${d}` as const)}
              </Radio>
            ))}
          </RadioGroup>
        </ModalBody>
        <ModalFooter>
          <Button variant="light" onPress={handlers.onCloseDrill}>
            {t("drill.cancel")}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

function WeakenConfirm({
  confirm,
  saving,
  handlers,
}: {
  confirm: ConfirmState | null;
  saving: boolean;
  handlers: SettingsHandlers;
}) {
  const t = useT(BACKUP_SETTINGS_CATALOGS);
  const move = confirm ? leadMove(confirm.moves) : "files_off";
  return (
    <Modal
      isOpen={confirm !== null}
      onClose={handlers.onCancelConfirm}
      size="md"
    >
      <ModalContent>
        <ModalHeader>{t(`confirm.${move}.title` as const)}</ModalHeader>
        <ModalBody>
          <ConfirmBody move={move} reauth={confirm?.reauth ?? false} />
        </ModalBody>
        <ModalFooter>
          <ConfirmActions
            move={move}
            reauth={confirm?.reauth ?? false}
            saving={saving}
            handlers={handlers}
          />
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

/** The confirm's consequence (decision D2): what stops, what stays, undo. */
export function ConfirmBody({
  move,
  reauth,
}: {
  move: WeakeningMove;
  reauth: boolean;
}) {
  const t = useT(BACKUP_SETTINGS_CATALOGS);
  return (
    <div className="flex flex-col gap-2">
      <p className="text-[13px]">{t(`confirm.${move}.body` as const)}</p>
      <p className="text-[12.5px] text-foreground/65">{t("confirm.undo")}</p>
      {reauth && (
        <div className="flex flex-col gap-0.5 rounded-lg border border-default-200 p-3">
          <strong className="text-[13px]">{t("confirm.reauth.title")}</strong>
          <span className="text-[12.5px] text-foreground/65">
            {t("confirm.reauth.body")}
          </span>
        </div>
      )}
    </div>
  );
}

/** Two controls: keep copying, or the act (danger tone, never a filled primary). */
export function ConfirmActions({
  move,
  reauth,
  saving,
  handlers,
}: {
  move: WeakeningMove;
  reauth: boolean;
  saving: boolean;
  handlers: Pick<SettingsHandlers, "onConfirm" | "onCancelConfirm">;
}) {
  const t = useT(BACKUP_SETTINGS_CATALOGS);
  return (
    <div className="flex flex-wrap justify-end gap-2">
      <Button variant="light" onPress={handlers.onCancelConfirm}>
        {t("confirm.keep")}
      </Button>
      <Button
        color="danger"
        variant="flat"
        isLoading={saving}
        onPress={handlers.onConfirm}
      >
        {reauth ? t("confirm.reauth.act") : t(`confirm.${move}.act` as const)}
      </Button>
    </div>
  );
}
