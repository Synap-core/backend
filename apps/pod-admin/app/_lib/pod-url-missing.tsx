"use client";

/**
 * Drawn instead of the console when it does not know where its pod is.
 * Without it every read would go to the console's own origin and fail one
 * by one; this says it once and offers the one thing that can help (a fresh
 * load). It stands outside the providers, so it reads no pod and no catalog
 * context.
 */

import { Button } from "@heroui/react";
import { RefreshCw } from "lucide-react";
import { podUrlMissingT } from "./pod-url-missing-copy";

export function PodUrlMissing() {
  const t = podUrlMissingT();
  return (
    <main className="flex min-h-screen items-center justify-center px-6 py-16">
      <div className="flex w-full max-w-md flex-col gap-4">
        <h1 className="font-heading text-[20px] font-medium tracking-tight text-foreground">
          {t("title")}
        </h1>
        <p className="text-[13.5px] leading-relaxed text-foreground/65">
          {t("body")}
        </p>
        <div className="flex justify-end">
          <Button
            size="sm"
            color="primary"
            radius="md"
            startContent={<RefreshCw className="h-3.5 w-3.5" />}
            onPress={() => window.location.reload()}
          >
            {t("reload")}
          </Button>
        </div>
      </div>
    </main>
  );
}
