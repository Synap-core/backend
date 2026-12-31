"use client";

/**
 * The frame every `/open` state draws in: `ReceiverShell`'s card around the
 * shared object skin (`app/_lib/object`). Loading, a failure, a bounce and a
 * hosted object all read as the same page, so a reader who lands on two of
 * them recognises the second.
 */

import type { ReactNode } from "react";
import { Button, CardBody } from "@heroui/react";
import { RotateCw } from "lucide-react";
import { useDesktopWindow } from "../_lib/desktop-window";
import { ReceiverShell, type ReceiverWidth } from "../_lib/receiver-shell";
import { PageSkeleton } from "../(admin)/components/page-header";
import { ObjectPage, type ObjectPageProps } from "../_lib/object/object-page";
import type { LoadFailure } from "../_lib/object/load-failure";
import type { ObjectCrumb } from "../_lib/object/object-header";
import { objectReadsWide } from "../_lib/object/object-width";
import type { ObjectFrame } from "../_lib/object/views/object-frame";
import { labelForOpenType } from "./open-params";
import { openT } from "./copy";
import type { StoredMediaRef } from "../_lib/media/stored-media-model";
import type { PersonSubject } from "../_lib/object/share/use-person-share";
import type { ShareState } from "../_lib/object/share/share-menu";
import { OpenReader, type ReaderModes } from "./open-reader";
import { PageReader } from "./open-page";
import type { ReaderLayout } from "./reader-model";

export function OpenCard({
  children,
  width,
}: {
  children: ReactNode;
  width?: ReceiverWidth;
}) {
  return (
    <ReceiverShell width={width} cardOnly={useDesktopWindow()}>
      <CardBody className="px-5 py-6 sm:px-7 sm:py-7">{children}</CardBody>
    </ReceiverShell>
  );
}

export function OpenLoading({ label = "Loading…" }: { label?: string }) {
  return (
    <OpenCard>
      <PageSkeleton rows={3} label={label} />
    </OpenCard>
  );
}

/**
 * An object page in the receiver card; `width` as `ReceiverShell` takes it.
 * With `reader` (`readerLayout`: big content that is drawn), the same page
 * reads in the whole window instead (`OpenReader`): its header becomes the
 * bar, its facts and Advanced move into the bar's ⋯.
 */
export function OpenObject({
  width,
  reader,
  modes,
  nounDoor,
  shareDocumentId,
  shareWebPage,
  shareFile,
  shareSubject,
  shareDoor,
  ...props
}: ObjectPageProps & {
  width?: ReceiverWidth;
  reader?: ReaderLayout | null;
  /** The ways to look at the body (a document: read, edit, source); reader only. */
  modes?: ReaderModes | null;
  /** What takes the kind noun's place in the bar (`OpenReader`); reader only. */
  nounDoor?: ReactNode;
  /** The document Share is of; reader only. */
  shareDocumentId?: string | null;
  /** That document is a web page; reader only. */
  shareWebPage?: boolean;
  /** That document is a stored file; reader only. */
  shareFile?: StoredMediaRef | null;
  /** The view Share can invite a person to read; reader only. */
  shareSubject?: PersonSubject | null;
  /** What takes Share's place in the bar (`OpenReader`); reader only. */
  shareDoor?: (share: ShareState) => ReactNode;
}) {
  if (reader) {
    return (
      <OpenReader
        layout={reader}
        header={props.header}
        facts={props.facts}
        advanced={props.advanced}
        modes={modes}
        nounDoor={nounDoor}
        shareDocumentId={shareDocumentId}
        shareWebPage={shareWebPage}
        shareFile={shareFile}
        shareSubject={shareSubject}
        shareDoor={shareDoor}
      >
        {props.children}
      </OpenReader>
    );
  }
  return (
    <OpenCard width={width}>
      <ObjectPage {...props} />
    </OpenCard>
  );
}

/**
 * A page with nothing to render but a sentence: an invalid link, a failed
 * load, nothing found. `chip` names the state.
 */
export function OpenMessage({
  kind,
  title,
  message,
  chip,
  breadcrumb,
  action,
}: {
  kind: string;
  title: string;
  message: string;
  chip: string;
  /** The trail back, when the page opened from another object. */
  breadcrumb?: ObjectCrumb[];
  /** The one thing to do about it (a failure's Try again). */
  action?: ReactNode;
}) {
  return (
    <OpenObject
      header={{
        kind,
        noun: kind === "open" ? "Open" : labelForOpenType(kind),
        title,
        summary: message,
        status: { kind: "unknown", label: chip },
        breadcrumb,
        primaryAction: action,
      }}
    />
  );
}

export function OpenFailure({
  kind,
  failure,
  breadcrumb,
  onRetry,
  retrying = false,
}: {
  kind: string;
  failure: LoadFailure;
  id: string;
  breadcrumb?: ObjectCrumb[];
  /**
   * Read it again. Offered only for a failure another try may clear: the
   * message says "Try again", so the page holds the button that does it
   * (page grammar §6: a failed state keeps its retry inside).
   */
  onRetry?: () => void;
  /** The read is being asked again. */
  retrying?: boolean;
}) {
  return (
    <OpenMessage
      kind={kind}
      title={failure.title}
      message={failure.message}
      chip={failure.chip}
      breadcrumb={breadcrumb}
      action={
        onRetry && failure.retry ? (
          <Button
            size="sm"
            variant="flat"
            radius="full"
            data-open-retry=""
            startContent={<RotateCw aria-hidden className="h-3.5 w-3.5" />}
            isLoading={retrying}
            onPress={onRetry}
          >
            {openT()("failure.retry")}
          </Button>
        ) : undefined
      }
    />
  );
}

/**
 * The receiver card's width for an object page: one with a rail, or of a kind
 * that reads wide (`objectReadsWide`: a document), reads at a document's
 * width (`lg`), any other at the default. The console's twin is
 * `consoleWidth`.
 */
export function openWidth(props: {
  rail?: ObjectPageProps["rail"];
  wide?: boolean;
  header?: { kind: string };
}): ReceiverWidth | undefined {
  return props.rail || props.wide || objectReadsWide(props.header?.kind)
    ? "lg"
    : undefined;
}

/** An object's receiver page: `/open/<kind>/<id>`. */
export function openPath(kind: string, id: string): string {
  return `/open/${kind}/${encodeURIComponent(id)}`;
}

/**
 * The receiver card as an object page's frame — every hosted kind draws in
 * it. A cell that IS its object's page reads in the whole window instead,
 * with only the window controls (`PageReader`): full screen.
 */
export const OPEN_FRAME: ObjectFrame = {
  full: "window",
  loading: (label) => <OpenLoading label={label} />,
  failure: ({ kind, id, failure }) => (
    <OpenFailure kind={kind} id={id} failure={failure} />
  ),
  object: (props) => <OpenObject width={openWidth(props)} {...props} />,
  page: (page) => <PageReader {...page} />,
  pathFor: openPath,
};
