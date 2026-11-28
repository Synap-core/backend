"use client";

/**
 * `/intelligence` — the AI of this pod, three objects on three tabs
 * (`?section=`, Your AI by default; plan "Intelligence page: domain map and
 * consolidation proposal", 27 Nov 2026):
 *   Your AI  — the signed-in person's own Synap AI: connected, what it runs
 *              on, what it may read (`_lib/your-ai-tab.tsx`)
 *   Models   — providers (each with its page), the models apps can choose,
 *              the image and embedding models (`_lib/models-tab.tsx`)
 *   Service  — the AI service that answers, and the others registered
 *              (`_lib/service-tab.tsx`)
 *
 * The desktop shows providers and routing through the same doors (founder,
 * 28 Nov 2026). Failed AI turns are read in the desktop app's Work ›
 * Activity, Failed; the line under the header points there.
 */

import { Sparkles } from "lucide-react";
import { Suspense } from "react";
import { ExitLink } from "../../../lib/exit-link";
import { WORK_EXIT } from "../../../lib/open-in";
import { UrlTabs, type UrlTab } from "../components/url-tabs";
import { PageShell } from "../components/page-header";
import {
  INTELLIGENCE_TABS,
  INTELLIGENCE_TAB_PARAM,
} from "./_lib/intelligence-model";
import { ModelsTab } from "./_lib/models-tab";
import { ServiceTab } from "./_lib/service-tab";
import { YourAiTab } from "./_lib/your-ai-tab";

const CONTENT: Record<
  (typeof INTELLIGENCE_TABS)[number]["key"],
  UrlTab["content"]
> = {
  "your-ai": <YourAiTab />,
  models: <ModelsTab />,
  service: <ServiceTab />,
};

const SECTIONS: UrlTab[] = INTELLIGENCE_TABS.map((t) => ({
  key: t.key,
  label: t.label,
  content: CONTENT[t.key],
}));

export default function IntelligencePage() {
  return (
    <PageShell>
      <header className="mb-6 flex items-start gap-3">
        <span
          aria-hidden
          className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-success/10 ring-1 ring-inset ring-success/25"
        >
          <Sparkles
            className="h-4 w-4 text-success"
            strokeWidth={2}
            aria-hidden
          />
        </span>
        <div className="flex flex-col gap-1">
          <h1 className="font-heading text-[22px] font-medium tracking-tight text-foreground">
            Intelligence
          </h1>
          <p className="text-[13px] text-foreground/65">
            Your AI, the models it may use, and the service that runs it.
          </p>
          <p className="text-[12.5px] text-foreground/65">
            <ExitLink
              exit={WORK_EXIT.failed}
              label="Failed AI turns → Work, in the desktop app"
            />
          </p>
        </div>
      </header>

      {/* `UrlTabs` reads `useSearchParams`, which must sit under Suspense;
          the default section is what the reader would see first anyway. */}
      <Suspense fallback={SECTIONS[0]!.content}>
        <UrlTabs
          param={INTELLIGENCE_TAB_PARAM}
          ariaLabel="Intelligence sections"
          tabs={SECTIONS}
        />
      </Suspense>
    </PageShell>
  );
}
