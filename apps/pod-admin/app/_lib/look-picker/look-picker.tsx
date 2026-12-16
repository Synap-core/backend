"use client";

/**
 * A document's look (Look picker slice 2, design f9e96135, recommendation
 * 1e8a8cf7): the header's renderer switch with "Change look…" as its last
 * item, and the Look picker it opens, on the shared picker shell (`../picker`)
 * the Home picker runs on.
 *
 *   list      the looks that exist (`model.ts` `lookPickerRead`): Read (the
 *             pack's editor, the default) and the installed cells made for
 *             documents; the CURRENT one marked; "Suggested" only once a
 *             template declares a look (no such field yet: none is shown).
 *             Then the invitation "Ask an AI to design a new look": a request
 *             to copy, naming the doors an agent already has (no second
 *             creation path).
 *   preview   the selected look drawing THIS document (the real cell, never a
 *             picture of it)
 *   footer    Cancel and ONE filled act, "Use this look": the ONE write door
 *             (`lookWrite`: `surfaces.create` on the `document` anchor, slot
 *             `detail`; Read takes a saved look off with `surfaces.detach`).
 *             An editor's save applies; an agent's or a reader's is a
 *             request, shown "Waiting for review"; a refusal is said.
 *   where     one line: saved for everyone, or, when this device has its own
 *             pick (the header switch), that it comes first, with a way to
 *             clear it.
 *
 * States: loading · failed read with Try again (never an empty list) ·
 * saving · saved (a receipt, the picker closes) · proposed · refused.
 */

import { useMemo, useState, type ReactNode } from "react";
import { addToast, Button } from "@heroui/react";
import { FileText, LayoutGrid, Sparkles } from "lucide-react";
import { trpc } from "../../../lib/trpc";
import { useT } from "../../../lib/i18n/locale-provider";
import { CopyButton, ErrorNote } from "../copy-button";
import { CellByKey } from "../object/content/rendered-object";
import { RendererSwitch } from "../object/content/renderer-switch";
import { useRendererPick } from "../object/content/renderer-pick";
import { cellName } from "../object/content/renderer-switch-model";
import {
  effectiveRenderersInput,
  framePackOf,
} from "../object/content/use-object-renderer";
import { lookWriteOutcome } from "../../(admin)/display/_lib/kind-looks/kind-looks-model";
import {
  PickerBody,
  PickerFooter,
  PickerGroupTitle,
  PickerHeader,
  PickerHint,
  PickerList,
  PickerModal,
  PickerPanes,
  PickerPreview,
  PickerPreviewFrame,
  PickerRow,
  usePickerSteps,
} from "../picker/picker";
import { LOOK_PICKER_CATALOGS } from "./copy";
import {
  AI_KEY,
  READ_KEY,
  deviceOverride,
  lookPickerRead,
  lookWrite,
  lookWriteError,
  type DocumentSubject,
  type LookChoice,
  type LookWrite,
  type LookWriteState,
} from "./model";

/**
 * The write a choice makes, and what it says: its state outlives the picker,
 * so a request sent for review still reads "Waiting for review" when the
 * picker opens again, and no second press files a twin.
 */
export function useLookWrite(onSaved: () => void) {
  const t = useT(LOOK_PICKER_CATALOGS);
  // The doors are called when a look is used, never at render (the header
  // mounts this on every text document).
  const utils = trpc.useUtils();
  const [state, setState] = useState<LookWriteState>({ kind: "idle" });

  const use = async (write: LookWrite, name: string) => {
    setState({ kind: "saving" });
    try {
      const res = (
        write.door === "create"
          ? await utils.client.surfaces.create.mutate(write.input)
          : await utils.client.surfaces.detach.mutate(write.input)
      ) as { status?: string; proposalId?: string | null };
      const outcome = lookWriteOutcome(res);
      if (outcome.kind === "proposed") {
        setState({ kind: "proposed", proposalId: outcome.proposalId });
        addToast({ title: t("look.proposed"), color: "default" });
        return;
      }
      setState({ kind: "idle" });
      addToast({ title: t("look.saved", { name }), color: "default" });
      // What a look write changed: the resolution and the object's surfaces.
      await Promise.all([
        utils.profiles.getEffectiveRenderers.invalidate(),
        utils.surfaces.forObject.invalidate(),
      ]);
      onSaved();
    } catch (err) {
      setState(lookWriteError(err));
    }
  };

  /** A failure belongs to its try: opening the picker again starts clean. */
  const clearFailed = () => {
    if (state.kind === "failed" || state.kind === "refused")
      setState({ kind: "idle" });
  };

  return { use, clearFailed, state };
}

/**
 * The document header's look control: the renderer switch (device pick, as
 * before) with "Change look…", and the picker it opens.
 */
export function DocumentLook({
  subject,
  workspaceId,
  title,
  readBody,
}: {
  subject: DocumentSubject;
  workspaceId: string | null;
  /** The document's title (the picker's heading, the preview frame's name). */
  title: string;
  /** The page's own reader: Read's preview when no editor is installed. */
  readBody?: ReactNode;
}) {
  const [picking, setPicking] = useState(false);
  const write = useLookWrite(() => setPicking(false));
  return (
    <>
      <RendererSwitch
        subject={subject}
        workspaceId={workspaceId}
        onChangeLook={() => {
          write.clearFailed();
          setPicking(true);
        }}
      />
      <LookPicker
        isOpen={picking}
        onClose={() => setPicking(false)}
        subject={subject}
        workspaceId={workspaceId}
        title={title}
        readBody={readBody}
        write={write}
      />
    </>
  );
}

/** The Look picker: the shared dialog, full screen on a phone. */
export function LookPicker({
  isOpen,
  onClose,
  ...body
}: {
  isOpen: boolean;
  onClose: () => void;
  subject: DocumentSubject;
  workspaceId: string | null;
  title: string;
  readBody?: ReactNode;
  write: ReturnType<typeof useLookWrite>;
}) {
  const t = useT(LOOK_PICKER_CATALOGS);
  return (
    <PickerModal
      isOpen={isOpen}
      onClose={onClose}
      closeLabel={t("look.pick.close")}
    >
      <LookPickerBody {...body} onClose={onClose} />
    </PickerModal>
  );
}

function LookPickerBody({
  subject,
  workspaceId,
  title,
  readBody,
  write,
  onClose,
}: {
  subject: DocumentSubject;
  workspaceId: string | null;
  title: string;
  readBody?: ReactNode;
  write: ReturnType<typeof useLookWrite>;
  onClose: () => void;
}) {
  const t = useT(LOOK_PICKER_CATALOGS);
  // The same reads the page's drawing makes (one cache entry each).
  const status = trpc.renderers.status.useQuery(undefined, { retry: false });
  const effective = trpc.profiles.getEffectiveRenderers.useQuery(
    effectiveRenderersInput(subject, { workspaceId }),
    { retry: false }
  );
  const meta = trpc.widgetDefinitions.listMeta.useQuery(undefined, {
    retry: false,
  });
  const names = useMemo(
    () =>
      new Map<string, string>(
        (meta.data ?? []).map((r) => [r.typeKey, r.name] as [string, string])
      ),
    [meta.data]
  );
  const read = lookPickerRead({ subject, status, effective, names });
  const pick = useRendererPick(subject);
  const retry = () => {
    void status.refetch();
    void effective.refetch();
  };

  const currentKey = read.state === "ready" ? read.currentKey : null;
  // `undefined` = untouched: the current look stands selected.
  const [pickedKey, setPickedKey] = useState<string | undefined>(undefined);
  const selected = pickedKey ?? currentKey;
  const steps = usePickerSteps(selected);
  const choose = (key: string) => {
    setPickedKey(key);
    steps.toPreview();
  };

  const looks = read.state === "ready" ? read.looks : [];
  const lookName = (c: LookChoice) => c.name ?? t("look.pick.read.name");
  const selectedLook = looks.find((c) => c.key === selected) ?? null;
  const waiting = write.state.kind === "proposed";
  const saving = write.state.kind === "saving";
  const request = t("look.ai.request", { title, id: subject.documentId });

  // The device's own pick, when it comes before the saved look.
  const override =
    read.state === "ready"
      ? deviceOverride(read, subject, pick.stored?.pick)
      : null;
  const readCellKey = looks.find((c) => c.key === READ_KEY)?.cellKey ?? null;
  const overrideName = !override
    ? null
    : override.kind === "basic"
      ? t("look.pick.device.basic")
      : override.cellKey === readCellKey
        ? t("look.pick.read.name")
        : cellName(override.cellKey, names);

  // The act this selection owns: the footer's ONE filled button.
  let act: ReactNode = null;
  let why: string | null = null;
  if (waiting && selected !== AI_KEY) {
    why = t("look.pick.why.waiting");
    act = (
      <p role="status" className="text-small text-foreground/70">
        {t("look.waiting")}
      </p>
    );
  } else if (selected === AI_KEY) {
    why = t("look.pick.why.ai");
    act = (
      <CopyButton
        text={request}
        label={t("look.pick.ai.copy")}
        copiedLabel={t("look.pick.ai.copied")}
        size="md"
        variant="solid"
        color="primary"
      />
    );
  } else if (selectedLook && read.state === "ready") {
    const isCurrent = selectedLook.key === read.currentKey;
    const planned = lookWrite({
      documentId: subject.documentId,
      choice: selectedLook,
      saved: read.saved,
      workspaceId,
    });
    why = isCurrent
      ? t("look.pick.why.isCurrent", { title })
      : selectedLook.key === READ_KEY
        ? t("look.pick.why.read", { title })
        : t("look.pick.why.set", { title });
    act = (
      <Button
        color="primary"
        isDisabled={saving || isCurrent || !planned}
        isLoading={saving}
        onPress={() => {
          if (planned) void write.use(planned, lookName(selectedLook));
        }}
      >
        {t("look.pick.use")}
      </Button>
    );
  }

  const preview = () => {
    if (selected === AI_KEY) {
      return (
        <PickerPreview
          name={t("look.pick.ai.name")}
          meta={t("look.pick.ai.label")}
        >
          <p className="max-w-prose whitespace-pre-wrap p-4 text-small text-foreground/80">
            {request}
          </p>
        </PickerPreview>
      );
    }
    if (selectedLook && read.state === "ready") {
      const cellKey = selectedLook.cellKey;
      const pack = cellKey ? framePackOf(read.status, cellKey) : undefined;
      return (
        <PickerPreview name={lookName(selectedLook)} meta={t("look.pick.live")}>
          <PickerPreviewFrame>
            {cellKey ? (
              <CellByKey
                // A new look is a new frame, never the old one fed another cell.
                key={cellKey}
                cellKey={cellKey}
                identity={{ documentId: subject.documentId }}
                workspaceId={workspaceId}
                title={title}
                fill
                roomDocumentId={subject.documentId}
                fallback={
                  readBody ?? <PickerHint>{t("look.pick.hint")}</PickerHint>
                }
                subject="cell"
                {...(pack ? { bundleSlug: pack } : {})}
              />
            ) : (
              (readBody ?? <PickerHint>{t("look.pick.hint")}</PickerHint>)
            )}
          </PickerPreviewFrame>
        </PickerPreview>
      );
    }
    return <PickerHint>{t("look.pick.hint")}</PickerHint>;
  };

  const row = (
    key: string,
    icon: ReactNode,
    name: string,
    meta: string,
    tags?: readonly string[]
  ) => (
    <PickerRow
      key={key}
      selected={selected === key}
      rowRef={steps.rowRef(key)}
      onPress={() => choose(key)}
      icon={icon}
      name={name}
      meta={meta}
      tags={tags}
    />
  );

  const list = (
    <>
      {read.state === "loading" && (
        <p role="status" className="px-2 text-small text-foreground/70">
          {t("look.pick.loading")}
        </p>
      )}
      {read.state === "failed" && (
        <div className="flex flex-wrap items-center gap-2 px-2">
          <p className="text-small text-foreground/70">
            {t("look.pick.failed")}
          </p>
          <Button size="sm" variant="flat" onPress={retry}>
            {t("look.pick.retry")}
          </Button>
        </div>
      )}
      <PickerList label={t("look.pick.list.label")}>
        {read.state === "ready" && (
          <>
            <PickerGroupTitle>{t("look.pick.group.have")}</PickerGroupTitle>
            {looks.map((c) =>
              row(
                c.key,
                c.key === READ_KEY ? (
                  <FileText className="h-4 w-4" aria-hidden />
                ) : (
                  <LayoutGrid className="h-4 w-4" aria-hidden />
                ),
                lookName(c),
                c.key === READ_KEY
                  ? t("look.pick.read.meta")
                  : t("look.pick.cell.meta"),
                // "Suggested" joins here once a template declares a look.
                [c.key === read.currentKey ? t("look.pick.currentTag") : ""]
              )
            )}
          </>
        )}
        <PickerGroupTitle>{t("look.pick.group.new")}</PickerGroupTitle>
        {row(
          AI_KEY,
          <Sparkles className="h-4 w-4" aria-hidden />,
          t("look.pick.ai.name"),
          t("look.pick.ai.meta")
        )}
      </PickerList>
    </>
  );

  return (
    <>
      <PickerHeader>{t("look.pick.title", { title })}</PickerHeader>
      <PickerBody>
        {(write.state.kind === "refused" || write.state.kind === "failed") && (
          <ErrorNote
            message={
              write.state.kind === "refused"
                ? t("look.refused")
                : t("look.failed")
            }
            detail={write.state.detail}
          />
        )}
        {saving && (
          <p role="status" className="sr-only">
            {t("look.saving")}
          </p>
        )}
        {read.state === "ready" && (
          <div className="flex flex-wrap items-center gap-2 text-small text-foreground/70">
            {override && overrideName ? (
              <>
                <span>
                  {t("look.pick.device.overrides", { name: overrideName })}
                </span>
                <Button size="sm" variant="light" onPress={pick.reset}>
                  {t("look.pick.device.clear")}
                </Button>
              </>
            ) : (
              <span>{t("look.pick.saved.everyone")}</span>
            )}
          </div>
        )}
        <PickerPanes
          steps={steps}
          list={list}
          preview={preview()}
          backLabel={t("look.pick.back")}
        />
      </PickerBody>
      <PickerFooter
        steps={steps}
        why={why}
        cancelLabel={t("look.pick.cancel")}
        onCancel={onClose}
        act={act}
      />
    </>
  );
}
