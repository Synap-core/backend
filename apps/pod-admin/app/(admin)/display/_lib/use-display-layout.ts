"use client";

/**
 * The person's gallery / list choice for the Display page (`display-layout.ts`
 * says where it is kept). Shown at once (the cached answer is set before the
 * pod answers), then read again to what the pod kept; a failed save says so
 * once, and the page keeps the choice until it is left.
 */
import { ambientCatalogLocale, createT } from "@synap-core/types/i18n";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { trpc } from "../../../../lib/trpc";
import { failureReceipt } from "../../../_lib/receipt/decision-receipt";
import { showReceipt } from "../../../_lib/receipt/decision-receipt-toast";
import type { ListLayout } from "../../components/view-switch";
import { CATALOGS } from "./copy";
import {
  DISPLAY_VIEW_CONTEXT,
  displayLayoutOf,
  viewModeFor,
} from "./display-layout";

export function useDisplayLayout(): {
  layout: ListLayout;
  setLayout: (next: ListLayout) => void;
} {
  const utils = trpc.useUtils();
  const modes = trpc.preferences.getViewModes.useQuery(undefined, {
    staleTime: 5 * 60_000,
  });
  const save = trpc.preferences.updateViewMode.useMutation({
    onMutate: (input) => {
      utils.preferences.getViewModes.setData(undefined, (old) => ({
        ...(old ?? {}),
        [input.context]: input.mode,
      }));
    },
    // Read again to what the pod kept, only once it kept it: after a
    // failed save the cache keeps the choice, so the page does not flip back.
    onSuccess: () => void utils.preferences.getViewModes.invalidate(),
    onError: (err) => {
      if (redirectToLoginIfUnauthorized(err)) return;
      const t = createT(ambientCatalogLocale(), CATALOGS);
      showReceipt(failureReceipt(t("layout.notSaved"), err));
    },
  });
  return {
    layout: displayLayoutOf(modes.data),
    setLayout: (next) =>
      save.mutate({ context: DISPLAY_VIEW_CONTEXT, mode: viewModeFor(next) }),
  };
}
