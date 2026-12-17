"use client";

/**
 * The picker shell: ONE dialog for choosing a look for something, shared by
 * the Home picker (`scope-home/`) and the Look picker. A list of candidates on
 * the left, a LARGE live preview of the selected one on the right (the real
 * renderer, never a redraw: the caller puts it in `PickerPreviewFrame`), and
 * in the footer a quiet Cancel and ONE filled act. Full screen on a phone,
 * where the list and the preview take turns and focus follows the move.
 *
 * The shell holds no data and no words: every label, row and act comes from
 * the caller by props. Its pure rules (caps, search threshold, phone step)
 * are in `model.ts`.
 */

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from "react";
import {
  Button,
  Input,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
} from "@heroui/react";
import { Check, X } from "lucide-react";
import { nextRadioIndex, phoneStepOf, type PickerStep } from "./model";

/**
 * A value that follows `value` after it has rested for `ms` (the search). Not
 * `useDebouncedQuery` (`(admin)/components/list-search-box`): that one owns the
 * box's text and trims it, and a picker's search reaches the pod as typed.
 */
export function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return settled;
}

/**
 * The dialog: centred, scrolling inside, full screen on a phone, with a named
 * icon close button. The close button is ours, not HeroUI's: HeroUI clones
 * the one it is given with its own `aria-label="Close"`, which would hide
 * `closeLabel` (a French "Fermer" included). Its content mounts only while
 * open, so each opening starts fresh.
 */
export function PickerModal({
  isOpen,
  onClose,
  closeLabel,
  children,
}: {
  isOpen: boolean;
  onClose: () => void;
  /** The close button's accessible name. */
  closeLabel: string;
  children: ReactNode;
}) {
  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      size="5xl"
      placement="center"
      scrollBehavior="inside"
      classNames={{
        base: "max-sm:m-0 max-sm:h-dvh max-sm:max-h-none max-sm:w-full max-sm:max-w-none max-sm:rounded-none",
      }}
      hideCloseButton
    >
      <ModalContent>
        {isOpen && (
          <>
            <Button
              isIconOnly
              size="sm"
              variant="light"
              aria-label={closeLabel}
              onPress={onClose}
              className="absolute end-1 top-1 z-10"
            >
              <X className="h-4 w-4" aria-hidden />
            </Button>
            {children}
          </>
        )}
      </ModalContent>
    </Modal>
  );
}

/** The dialog's title. */
export function PickerHeader({ children }: { children: ReactNode }) {
  return <ModalHeader className="pr-12 text-medium">{children}</ModalHeader>;
}

/** The dialog's body: what comes between the title and the footer. */
export function PickerBody({ children }: { children: ReactNode }) {
  return <ModalBody className="gap-3 pb-4">{children}</ModalBody>;
}

/** What `usePickerSteps` gives the panes, the rows and the footer. */
export interface PickerSteps {
  /** The pane a phone shows. */
  phoneStep: PickerStep;
  /** Something is selected: the phone offers the way back to the list. */
  showBack: boolean;
  /** Move to the preview (a row was pressed): focus goes to the back button. */
  toPreview: () => void;
  /** Move back to the list: focus goes to the selected row. */
  toList: () => void;
  /** The phone's back button. */
  backRef: Ref<HTMLButtonElement>;
  /** Each row's ref, by its key, so focus can return to it. */
  rowRef: (key: string) => (el: HTMLButtonElement | null) => void;
}

/**
 * The phone's two steps. On a phone the list and the preview take turns:
 * focus follows the move (list to preview: the back button; back: the row
 * that was selected). Only a move between the two steps moves focus, never a
 * re-selection.
 */
export function usePickerSteps(selected: string | null): PickerSteps {
  const [step, setStep] = useState<PickerStep | null>(null);
  const backRef = useRef<HTMLButtonElement | null>(null);
  const rowRefs = useRef(new Map<string, HTMLButtonElement>());
  useEffect(() => {
    if (step === "preview") backRef.current?.focus();
    else if (step === "list" && selected)
      rowRefs.current.get(selected)?.focus();
    // Only a move between the two steps moves focus, never a re-selection.
  }, [step]);
  return {
    phoneStep: phoneStepOf(step, selected),
    showBack: selected !== null,
    toPreview: () => setStep("preview"),
    toList: () => setStep("list"),
    backRef,
    rowRef: (key) => (el) => {
      if (el) rowRefs.current.set(key, el);
      else rowRefs.current.delete(key);
    },
  };
}

/**
 * The two panes: the list on the left, the preview on the right (one at a
 * time on a phone, with a back button over the preview while something is
 * selected).
 */
export function PickerPanes({
  steps,
  list,
  preview,
  backLabel,
}: {
  steps: PickerSteps;
  /** The list pane's content: what is current, the search, the rows. */
  list: ReactNode;
  /** The preview pane's content (`PickerPreview`, or a hint). */
  preview: ReactNode;
  /** The phone's back button words. */
  backLabel: string;
}) {
  return (
    <div className="flex min-h-[320px] flex-1 gap-4 md:h-[60vh]">
      <div
        className={`${
          steps.phoneStep === "preview" ? "hidden md:flex" : "flex"
        } w-full shrink-0 flex-col gap-1 overflow-y-auto md:w-72`}
      >
        {list}
      </div>
      <div
        className={`${
          steps.phoneStep === "list" ? "hidden md:flex" : "flex"
        } min-w-0 flex-1 flex-col gap-2`}
      >
        {steps.showBack && (
          <Button
            size="sm"
            variant="light"
            ref={steps.backRef}
            className="self-start md:hidden"
            onPress={steps.toList}
          >
            {backLabel}
          </Button>
        )}
        {preview}
      </div>
    </div>
  );
}

/** The search field over the list (shown per `showsSearch`). */
export function PickerSearch({
  label,
  value,
  onValueChange,
}: {
  /** Its accessible name, also its placeholder. */
  label: string;
  value: string;
  onValueChange: (value: string) => void;
}) {
  return (
    <Input
      size="sm"
      radius="md"
      variant="bordered"
      type="search"
      aria-label={label}
      placeholder={label}
      value={value}
      onValueChange={onValueChange}
    />
  );
}

/**
 * The rows: ONE radio group, named; group titles are headings, "Show all" a
 * button of its own. The group is ONE Tab stop (roving tabindex): the
 * selected row, else the first; the arrow keys (and Home, End) move to a row
 * and select it, as a radio group does. So the keyboard reaches the footer's
 * act in a few presses, whatever the number of rows. This list owns every
 * row's `tabIndex` (a row never sets its own).
 */
export function PickerList({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const radios = () => [
    ...(ref.current?.querySelectorAll<HTMLElement>('[role="radio"]') ?? []),
  ];
  // After every draw: the rows, the selection or the search may have changed.
  useLayoutEffect(() => {
    const rows = radios();
    const checked = rows.findIndex(
      (r) => r.getAttribute("aria-checked") === "true"
    );
    rows.forEach((r, i) => {
      r.tabIndex = i === (checked >= 0 ? checked : 0) ? 0 : -1;
    });
  });
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const rows = radios();
    const from = rows.indexOf(e.target as HTMLElement);
    if (from < 0) return;
    const to = nextRadioIndex(e.key, from, rows.length);
    if (to === null) return;
    e.preventDefault();
    const row = rows[to]!;
    row.focus();
    // A radio group selects the row the arrows reach.
    if (row.getAttribute("aria-checked") !== "true") row.click();
  };
  return (
    <div
      ref={ref}
      role="radiogroup"
      aria-label={label}
      className="flex flex-col gap-0.5"
      onKeyDown={onKeyDown}
    >
      {children}
    </div>
  );
}

/** A group's title inside the list. */
export function PickerGroupTitle({ children }: { children: ReactNode }) {
  return (
    <h3 className="px-2 pt-2 text-tiny font-medium uppercase tracking-wide text-foreground/65">
      {children}
    </h3>
  );
}

/**
 * One candidate: an icon, its name and one line about it, an optional tag;
 * the selected one carries a check mark (a mark, not only a tint: hover and
 * selection must not look alike).
 */
export function PickerRow({
  selected,
  icon,
  name,
  meta,
  tag,
  tags,
  onPress,
  rowRef,
}: {
  selected: boolean;
  icon: ReactNode;
  name: string;
  meta: string;
  /** A short mark at the row's end (e.g. "Suggested"). */
  tag?: string;
  /**
   * Several short marks at the row's end, in order, after `tag` (the Look
   * picker's "Suggested" and "Current" on one row). Empty strings are dropped.
   */
  tags?: readonly string[];
  onPress: () => void;
  rowRef?: (el: HTMLButtonElement | null) => void;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      ref={rowRef}
      onClick={onPress}
      className={`flex w-full items-center gap-3 rounded-md px-2 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-primary ${
        selected
          ? "bg-primary/10 ring-1 ring-inset ring-primary/40"
          : "hover:bg-foreground/[0.05]"
      }`}
    >
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-foreground/[0.06]">
        {icon}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-small font-medium text-foreground">
          {name}
        </span>
        <span className="truncate text-tiny text-foreground/65">{meta}</span>
      </span>
      {tag && <span className="text-tiny text-primary">{tag}</span>}
      {tags?.map((mark) =>
        mark ? (
          <span key={mark} className="text-tiny text-primary">
            {mark}
          </span>
        ) : null
      )}
      {selected && (
        <Check
          className="h-4 w-4 shrink-0 text-primary"
          aria-hidden
          data-picker-check
        />
      )}
    </button>
  );
}

/** "Show all": opens the rows behind the cap (`capRows` `hidden`). */
export function PickerShowAll({
  label,
  onPress,
}: {
  label: string;
  onPress: () => void;
}) {
  return (
    <Button
      size="sm"
      variant="light"
      className="justify-start"
      onPress={onPress}
    >
      {label}
    </Button>
  );
}

/** The selected candidate's preview: its name, one line, then its body. */
export function PickerPreview({
  name,
  meta,
  children,
}: {
  name: string;
  meta: string;
  children: ReactNode;
}) {
  return (
    <>
      <div className="flex flex-col">
        <p className="text-small font-medium text-foreground">{name}</p>
        <p className="text-tiny text-foreground/65">{meta}</p>
      </div>
      {children}
    </>
  );
}

/** The live preview's canvas: a bounded box the real renderer fills. */
export function PickerPreviewFrame({ children }: { children: ReactNode }) {
  return (
    <div className="relative min-h-[240px] flex-1 overflow-hidden rounded-lg border border-foreground/10">
      {children}
    </div>
  );
}

/** Nothing selected yet: one sentence in the preview pane. */
export function PickerHint({ children }: { children: ReactNode }) {
  return (
    <p className="m-auto max-w-xs p-4 text-center text-small text-foreground/65">
      {children}
    </p>
  );
}

/**
 * The footer: why the act does what it does (wide screens), a quiet Cancel and
 * ONE filled act (the selection's; none while nothing is selected). On a
 * phone the list step hides it when there is an act: the act belongs to the
 * preview step.
 */
export function PickerFooter({
  steps,
  why,
  cancelLabel,
  onCancel,
  act,
}: {
  steps: PickerSteps;
  why: string | null;
  cancelLabel: string;
  onCancel: () => void;
  /** The ONE filled act, or null. */
  act: ReactNode;
}) {
  return (
    <ModalFooter
      className={`${
        steps.phoneStep === "list" && act ? "hidden md:flex" : "flex"
      } items-center gap-2`}
    >
      {why && (
        <span className="mr-auto hidden text-tiny text-foreground/65 sm:inline">
          {why}
        </span>
      )}
      <Button variant="light" onPress={onCancel}>
        {cancelLabel}
      </Button>
      {act}
    </ModalFooter>
  );
}
