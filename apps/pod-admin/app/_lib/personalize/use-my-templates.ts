"use client";

/** The person's own page templates: the read, and keeping or removing one. */

import { addToast } from "@heroui/react";
import { trpc } from "../../../lib/trpc";
import { useT } from "../../../lib/i18n/locale-provider";
import type { PageRecipe } from "../object/content/made-page";
import { PERSONALIZE_CATALOGS } from "./copy";
import type { MyTemplate } from "./personalize-model";

export interface MyTemplates {
  list: readonly MyTemplate[];
  /** The read failed: said, never drawn as "none". */
  failed: boolean;
  retry: () => void;
  saving: boolean;
  /** Resolves true once kept; a failure is said and resolves false. */
  save: (name: string, recipe: PageRecipe) => Promise<boolean>;
  remove: (id: string) => Promise<void>;
}

export function useMyTemplates(): MyTemplates {
  const t = useT(PERSONALIZE_CATALOGS);
  const utils = trpc.useUtils();
  const read = trpc.preferences.pageTemplates.useQuery(undefined, {
    retry: false,
  });
  const keep = trpc.preferences.savePageTemplate.useMutation();
  const drop = trpc.preferences.removePageTemplate.useMutation();
  return {
    list: read.data?.templates ?? [],
    failed: read.isError,
    retry: () => void read.refetch(),
    saving: keep.isPending,
    save: async (name, recipe) => {
      try {
        utils.preferences.pageTemplates.setData(
          undefined,
          await keep.mutateAsync({ name, ...recipe })
        );
        addToast({ title: t("mine.saved", { name }), color: "success" });
        return true;
      } catch (err) {
        // The one refusal with a next step: they are at the most they can keep.
        const full =
          (err as { data?: { code?: string } | null }).data?.code ===
          "PRECONDITION_FAILED";
        addToast({
          title: t(full ? "mine.full" : "mine.failed"),
          color: "danger",
        });
        return false;
      }
    },
    remove: async (id) => {
      try {
        utils.preferences.pageTemplates.setData(
          undefined,
          await drop.mutateAsync({ id })
        );
        addToast({ title: t("mine.removed"), color: "default" });
      } catch {
        addToast({ title: t("mine.removeFailed"), color: "danger" });
      }
    },
  };
}
