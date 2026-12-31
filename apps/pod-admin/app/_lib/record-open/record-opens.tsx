"use client";

/**
 * Remembers what the signed-in person opens (`resourceState.open`), so it can
 * come first later. Mounted once in `app/providers.tsx`; renders nothing.
 *
 * The write goes through the plain tRPC client, never a react-query mutation:
 * any mutation marks every kept page read stale (`providers.tsx`), and opening
 * a page must not cost the next one its cache. It runs after the page, and a
 * failure reaches the browser console only: the person asked for nothing.
 */

import { Suspense, useEffect } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { trpc } from "../../../lib/trpc";
import { SM_UP, useMediaQuery } from "../../../lib/use-media-query";
import { BESIDE_PARAM } from "../beside/beside-model";
import {
  afterRealOpen,
  objectBeside,
  objectOfPath,
  type OpenedObject,
} from "./opened-object";

export function RecordOpens() {
  // `useSearchParams` must sit under Suspense.
  return (
    <Suspense fallback={null}>
      <FromAddress />
    </Suspense>
  );
}

function FromAddress() {
  const pathname = usePathname();
  const params = useSearchParams();
  // Under 640 px the panel is not drawn: the address alone opened nothing.
  const fits = useMediaQuery(SM_UP);
  const page = pathname ? objectOfPath(pathname) : null;
  const beside = fits ? objectBeside(params?.get(BESIDE_PARAM) ?? null) : null;
  return (
    <>
      {page && <RecordOpen {...page} />}
      {beside && <RecordOpen {...beside} />}
    </>
  );
}

function RecordOpen({ resourceType, resourceId }: OpenedObject) {
  const { client } = trpc.useUtils();
  useEffect(
    () =>
      afterRealOpen(
        () => {
          client.resourceState.open
            .mutate({ resourceType, resourceId })
            .catch((error: unknown) => {
              console.warn(
                `[record-open] ${resourceType} ${resourceId} was not recorded.`,
                error
              );
            });
        },
        document,
        navigator
      ),
    [client, resourceType, resourceId]
  );
  return null;
}
