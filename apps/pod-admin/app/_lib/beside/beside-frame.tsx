"use client";

/**
 * `BESIDE_FRAME`: the frame an object page draws in when it opens beside
 * another page (`ObjectFrame`, `app/_lib/object/views/object-frame.tsx`).
 * The same `ObjectPage` the kind draws everywhere, at a panel's width
 * (page grammar §4: a side panel is the same page at `sm`): no card, no
 * crumbs, and a rail read UNDER the body, since there is no room beside it.
 *
 * Loading, a failed read and the loaded page are the kind's own views; the
 * frame only adds what a panel needs: a failed read offers Try again
 * (`BesideRetryContext`, the panel reads the object again by mounting it
 * anew), and the way to the app, as every frame does.
 */

import { createContext, useContext } from "react";
import { Button } from "@heroui/react";
import { PageSkeleton } from "../../(admin)/components/page-header";
import { ObjectPage, type ObjectPageProps } from "../object/object-page";
import { OpenInAppLink } from "../object/open-in-app-link";
import type { ObjectFrame } from "../object/views/object-frame";
import type { LoadFailure } from "../object/load-failure";
import { useT } from "../../../lib/i18n/locale-provider";
import { openPath } from "../../open/open-shell";
import { CATALOGS } from "./copy";

/** Read the object again: the panel mounts its body anew. Null: no retry. */
export const BesideRetryContext = createContext<(() => void) | null>(null);

/**
 * The page at a panel's width: what a rail holds reads after the body, in
 * its own named region, and the facts stay above the body.
 */
export function BesideObject({ rail, railLabel, ...props }: ObjectPageProps) {
  return (
    <ObjectPage {...props}>
      {props.children}
      {rail ? (
        <section
          aria-label={railLabel}
          className="flex flex-col gap-6 border-t border-foreground/[0.06] pt-6"
        >
          {rail}
        </section>
      ) : null}
    </ObjectPage>
  );
}

function BesideFailure({
  kind,
  id,
  failure,
  openIn,
}: {
  kind: string;
  id: string;
  failure: LoadFailure;
  openIn: boolean;
}) {
  const retry = useContext(BesideRetryContext);
  const t = useT(CATALOGS);
  return (
    <ObjectPage
      header={{
        kind,
        title: failure.title,
        summary: failure.message,
        status: { kind: "unknown", label: failure.chip },
        primaryAction: retry ? (
          <Button size="sm" variant="flat" onPress={retry}>
            {t("panel.retry")}
          </Button>
        ) : undefined,
        secondaryActions: openIn ? (
          <OpenInAppLink type={kind} id={id} />
        ) : undefined,
      }}
    />
  );
}

export const BESIDE_FRAME: ObjectFrame = {
  loading: (label) => <PageSkeleton rows={3} label={label} />,
  failure: ({ kind, id, failure, openIn = true }) => (
    <BesideFailure kind={kind} id={id} failure={failure} openIn={openIn} />
  ),
  object: (props) => <BesideObject {...props} />,
  // Another object reached from the panel ("Run again", a parent session)
  // opens as its page, as from the receiver card.
  pathFor: openPath,
};
