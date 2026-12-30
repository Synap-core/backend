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
 *             Only Read: one sentence says no other look exists yet. No
 *             "make a new look" row: no door makes a cell for documents yet
 *             (the cell door takes only `CONTENT_KINDS`).
 *   preview   the selected look drawing THIS document in REVIEW MODE, on the
 *             person's own data: no live room, no write, no action (the
 *             page's own editor stays the one that edits)
 *   footer    Cancel and ONE filled act, "Use for this document": the ONE
 *             write door (`lookWrite`: `surfaces.create` on the `document`
 *             anchor, slot `detail`; Read takes a saved look off with
 *             `surfaces.detach`), run by the pickers' one write hook
 *             (`../picker/write`). An editor's save applies; an agent's or a
 *             member's is a request: that look says "Waiting for review" with
 *             a door to the request, read from the request itself
 *             (`pending.ts`, `proposals.get`), so it holds across a reload and
 *             ends once the request is decided. A reader who cannot write in
 *             the document's space is told so, with no act.
 *   where     one line: saved for everyone; or, when this device has its own
 *             pick (the header switch), what it shows; "Show the saved look"
 *             only when that pick hides a saved look.
 *
 * States: loading · failed read with Try again (never an empty list) ·
 * saving · saved (a receipt, the picker closes) · nothing to change ·
 * proposed · refused · failed.
 */

import {
  cloneElement,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import Link from "next/link";
import { Button } from "@heroui/react";
import { FileText, LayoutGrid } from "lucide-react";
import type { CellFrameReview } from "@synap-core/types/cell-bridge";
import { trpc } from "../../../lib/trpc";
import { useT } from "../../../lib/i18n/locale-provider";
import { ErrorNote } from "../copy-button";
import { CellByKey } from "../object/content/rendered-object";
import { RendererSwitch } from "../object/content/renderer-switch";
import { useRendererPick } from "../object/content/renderer-pick";
import { cellName } from "../object/content/renderer-switch-model";
import {
  en as switchEn,
  fr as switchFr,
} from "../object/content/renderer-switch-copy";
import {
  effectiveRenderersInput,
  framePackOf,
  readRenderersStatus,
} from "../object/content/use-object-renderer";
import { SAMPLE_READ } from "../../(admin)/display/blocks/cells/_lib/cell-sample-read";
import { homeWriteAccess } from "../scope-home/model";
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
import { usePickerWrite } from "../picker/write";
import { LOOK_PICKER_CATALOGS } from "./copy";
import {
  READ_KEY,
  deviceOverride,
  isCurrentChoice,
  lookPickerRead,
  lookWrite,
  readCellKeyOf,
  type DocumentSubject,
  type LookChoice,
} from "./model";
import { usePendingLook } from "./pending";

/** The renderer switch's words: "Basic" is one name wherever it is shown. */
const SWITCH_CATALOGS = { en: switchEn, fr: switchFr };

/**
 * The preview's review mode, on the person's own data (as Display's "Run with
 * my data" runs a kept version): reads only, no write, no link.
 */
const ON_MY_DATA: CellFrameReview = {
  source: "pod",
  sample: SAMPLE_READ,
  withMyData: true,
};

/** Run `f` after the frame the browser paints next (after a dialog's own focus restore). */
function afterPaint(f: () => void): () => void {
  if (typeof requestAnimationFrame === "function") {
    const id = requestAnimationFrame(() => f());
    return () => cancelAnimationFrame(id);
  }
  const id = setTimeout(f, 0);
  return () => clearTimeout(id);
}

/**
 * The document header's look control: the renderer switch (device pick, as
 * before) with "Change look…", and the picker it opens. Focus goes back to
 * the switch's button when the picker closes (the menu item that opened it
 * is gone by then).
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
  const t = useT(LOOK_PICKER_CATALOGS);
  const [picking, setPicking] = useState(false);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (picking) {
      wasOpen.current = true;
      return;
    }
    if (!wasOpen.current) return;
    wasOpen.current = false;
    return afterPaint(() => trigger.current?.focus());
  }, [picking]);
  // The editor is named "Read" in the header's menu too (one look, one name).
  const status = trpc.renderers.status.useQuery(undefined, { retry: false });
  const parsed = readRenderersStatus(status.data);
  const readCell = parsed ? readCellKeyOf(parsed, subject) : null;
  const readName = t("look.pick.read.name");
  const nameOverrides = useMemo(
    () => new Map<string, string>(readCell ? [[readCell, readName]] : []),
    [readCell, readName]
  );
  return (
    <>
      <RendererSwitch
        subject={subject}
        workspaceId={workspaceId}
        onChangeLook={() => setPicking(true)}
        nameOverrides={nameOverrides}
        triggerRef={trigger}
      />
      <LookPicker
        isOpen={picking}
        onClose={() => setPicking(false)}
        subject={subject}
        workspaceId={workspaceId}
        title={title}
        readBody={readBody}
      />
    </>
  );
}

/** The Look picker behind a button of the page's ("Create its page"). */
export function LookPickerDoor({
  button,
  ...body
}: {
  button: ReactElement<{ onPress?: () => void }>;
  subject: DocumentSubject;
  workspaceId: string | null;
  title: string;
  readBody?: ReactNode;
}) {
  const [picking, setPicking] = useState(false);
  return (
    <>
      {cloneElement(button, { onPress: () => setPicking(true) })}
      <LookPicker
        isOpen={picking}
        onClose={() => setPicking(false)}
        {...body}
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
  onClose,
}: {
  subject: DocumentSubject;
  workspaceId: string | null;
  title: string;
  readBody?: ReactNode;
  onClose: () => void;
}) {
  const t = useT(LOOK_PICKER_CATALOGS);
  const sw = useT(SWITCH_CATALOGS);
  const utils = trpc.useUtils();
  // The same reads the page's drawing makes (one cache entry each).
  const status = trpc.renderers.status.useQuery(undefined, { retry: false });
  const effective = trpc.profiles.getEffectiveRenderers.useQuery(
    effectiveRenderersInput(subject, { workspaceId }),
    { retry: false }
  );
  const meta = trpc.widgetDefinitions.listMeta.useQuery(undefined, {
    retry: false,
  });
  const mySpaces = trpc.workspaces.list.useQuery(undefined, {
    // The reader's seat in the document's space decides the act.
    staleTime: 60_000,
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
  const access = homeWriteAccess(workspaceId, mySpaces);
  const retry = () => {
    void status.refetch();
    void effective.refetch();
  };

  // The request sent for review on this document, read from the request.
  const kept = usePendingLook(subject.documentId);
  const request = trpc.proposals.get.useQuery(
    { proposalId: kept.pending?.proposalId ?? "" },
    { enabled: Boolean(kept.pending), retry: false }
  );
  const requestStatus = (request.data as { status?: string } | undefined)
    ?.status;
  const decided =
    Boolean(kept.pending) &&
    (request.isError ||
      (requestStatus !== undefined && requestStatus !== "pending"));
  useEffect(() => {
    if (!decided) return;
    // Decided (or gone): nothing waits; what it changed is read again.
    kept.set(null);
    void utils.profiles.getEffectiveRenderers.invalidate();
  }, [decided]);
  // Until the request is read, its look still waits (no twin request).
  const waitingKey = kept.pending && !decided ? kept.pending.key : null;

  const create = trpc.surfaces.create.useMutation();
  const detach = trpc.surfaces.detach.useMutation();
  const saving = create.isPending || detach.isPending;
  const write = usePickerWrite();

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
  const readName = t("look.pick.read.name");
  const lookName = (c: LookChoice) => c.name ?? readName;
  const selectedLook = looks.find((c) => c.key === selected) ?? null;

  const use = (choice: LookChoice) => {
    if (read.state !== "ready") return;
    const planned = lookWrite({
      documentId: subject.documentId,
      choice,
      saved: read.saved,
      workspaceId,
    });
    if (!planned) return;
    const name = lookName(choice);
    void write.run(
      async () =>
        (planned.door === "create"
          ? await create.mutateAsync(planned.input)
          : await detach.mutateAsync(planned.input)) as {
          status?: string;
          proposalId?: string | null;
        },
      {
        // A detach that found nothing changed nothing: said so.
        applied: (res) =>
          res.status === "absent"
            ? t("look.unchanged")
            : t("look.saved", { name }),
        proposed: t("look.proposed"),
        reread: () =>
          Promise.all([
            utils.profiles.getEffectiveRenderers.invalidate(),
            utils.surfaces.forObject.invalidate(),
          ]),
        onApplied: onClose,
        onProposed: (proposalId) => {
          if (proposalId) kept.set({ proposalId, key: choice.key });
        },
      }
    );
  };

  // The device's own pick, when it comes before what is saved.
  const override =
    read.state === "ready"
      ? deviceOverride(read, subject, pick.stored?.pick)
      : null;
  const readCell = looks.find((c) => c.key === READ_KEY)?.cellKey ?? null;
  const overrideName = !override
    ? null
    : override.kind === "basic"
      ? sw("switch.basic")
      : override.cellKey === readCell
        ? readName
        : cellName(override.cellKey, names);
  const currentLook = looks.find((c) => c.key === currentKey) ?? null;
  // A look is saved and drawn for everyone (not the default Read).
  const savedShown = currentKey !== null && currentKey !== READ_KEY;

  // The act this selection owns: the footer's ONE filled button.
  let act: ReactNode = null;
  let why: string | null = null;
  if (access !== "read-only" && selectedLook && read.state === "ready") {
    if (waitingKey === selectedLook.key && kept.pending) {
      why = t("look.pick.why.waiting");
      act = (
        <span className="flex items-center gap-2">
          <span role="status" className="text-small text-foreground/70">
            {t("look.waiting")}
          </span>
          <Link
            href={`/proposal/${encodeURIComponent(kept.pending.proposalId)}`}
            className="text-small font-medium text-primary underline-offset-2 hover:underline"
          >
            {t("look.waiting.open")}
          </Link>
        </span>
      );
    } else {
      const unchanged = isCurrentChoice(read, selectedLook.key);
      const planned = lookWrite({
        documentId: subject.documentId,
        choice: selectedLook,
        saved: read.saved,
        workspaceId,
      });
      why = unchanged
        ? t("look.pick.why.isCurrent", { title })
        : selectedLook.key !== READ_KEY
          ? t("look.pick.why.set", { title })
          : read.currentKey === READ_KEY
            ? t("look.pick.why.clear", { title })
            : t("look.pick.why.read", { title });
      act = (
        <Button
          color="primary"
          isDisabled={saving || unchanged || !planned}
          isLoading={saving}
          onPress={() => use(selectedLook)}
        >
          {t("look.pick.use")}
        </Button>
      );
    }
  }

  const preview = () => {
    if (selectedLook && read.state === "ready") {
      const cellKey = selectedLook.cellKey;
      const pack = cellKey ? framePackOf(read.status, cellKey) : undefined;
      const hint = <PickerHint>{t("look.pick.hint")}</PickerHint>;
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
                // Review mode, no room: a preview never edits the document.
                review={ON_MY_DATA}
                fallback={readBody ?? hint}
                subject="cell"
                {...(pack ? { bundleSlug: pack } : {})}
              />
            ) : (
              (readBody ?? hint)
            )}
          </PickerPreviewFrame>
        </PickerPreview>
      );
    }
    return <PickerHint>{t("look.pick.hint")}</PickerHint>;
  };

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
      {read.state === "ready" && (
        <PickerList label={t("look.pick.list.label")}>
          <PickerGroupTitle>{t("look.pick.group.have")}</PickerGroupTitle>
          {looks.map((c) => (
            <PickerRow
              key={c.key}
              selected={selected === c.key}
              rowRef={steps.rowRef(c.key)}
              onPress={() => choose(c.key)}
              icon={
                c.key === READ_KEY ? (
                  <FileText className="h-4 w-4" aria-hidden />
                ) : (
                  <LayoutGrid className="h-4 w-4" aria-hidden />
                )
              }
              name={lookName(c)}
              meta={
                c.key === READ_KEY
                  ? t("look.pick.read.meta")
                  : t("look.pick.cell.meta")
              }
              // "Suggested" joins here once a template declares a look.
              tags={[
                c.key === read.currentKey ? t("look.pick.currentTag") : "",
              ]}
            />
          ))}
        </PickerList>
      )}
      {read.state === "ready" && looks.length === 1 && (
        <p className="px-2 text-small text-foreground/70">
          {t("look.pick.none")}
        </p>
      )}
    </>
  );

  return (
    <>
      <PickerHeader>{t("look.pick.title", { title })}</PickerHeader>
      <PickerBody>
        {write.state.kind === "failed" && (
          <ErrorNote
            message={write.state.refused ? t("look.refused") : t("look.failed")}
            detail={write.state.detail}
          />
        )}
        {access === "read-only" ? (
          <p className="max-w-prose text-small text-foreground/70">
            {t("look.pick.readOnly")}
          </p>
        ) : (
          read.state === "ready" && (
            <div className="flex flex-wrap items-center gap-2 text-small text-foreground/70">
              {override && overrideName ? (
                savedShown ? (
                  <>
                    <span>
                      {t("look.pick.device.overrides", { name: overrideName })}
                    </span>
                    <Button size="sm" variant="light" onPress={pick.reset}>
                      {t("look.pick.device.clear")}
                    </Button>
                  </>
                ) : (
                  <span>
                    {t("look.pick.device.only", {
                      name: overrideName,
                      current: currentLook ? lookName(currentLook) : readName,
                    })}
                  </span>
                )
              ) : (
                <span>{t("look.pick.saved.everyone")}</span>
              )}
            </div>
          )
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
