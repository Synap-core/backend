"use client";

/**
 * `/intelligence` — AI providers (founder, 10–11 Dec 2026: the nav's word,
 * `navLabel`; the route stays): the AI of this pod, three objects on three tabs
 * (`?section=`, Your AI by default; plan "Intelligence page: domain map and
 * consolidation proposal", 27 Nov 2026):
 *   Your AI  — the signed-in person's own Synap AI: connected, what it runs
 *              on, what it may read (`_lib/your-ai-tab.tsx`)
 *   Models   — providers (each with its page), the models apps can choose,
 *              the image and embedding models (`_lib/models-tab.tsx`)
 *   Service  — the AI service that answers, and the others registered
 *              (`_lib/service-tab.tsx`)
 *
 * Providers and routing are read and written through the shared doors
 * (founder, 28 Nov 2026).
 */

import { Sparkles } from "lucide-react";
import { Suspense } from "react";
import { navWord } from "../components/copy";
import { UrlTabs, type UrlTab } from "../components/url-tabs";
import { PageShell } from "../components/page-header";
import {
  INTELLIGENCE_TABS,
  INTELLIGENCE_TAB_PARAM,
} from "./_lib/intelligence-model";
import { ModelsTab } from "./_lib/models-tab";
import { ServiceTab } from "./_lib/service-tab";
import { YourAiTab } from "./_lib/your-ai-tab";
import { useSettingsTitle } from "../components/use-settings-title";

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
  const settingsTitle = useSettingsTitle("aiProviders");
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
          <h1 className="font-heading type-title font-medium tracking-tight text-foreground">
            {settingsTitle}
          </h1>
          <p className="type-caption text-foreground/65">
            Your AI, the models it may use, and the service that runs it.
          </p>
        </div>
      </header>

      {/* `UrlTabs` reads `useSearchParams`, which must sit under Suspense;
          the default section is what the reader would see first anyway. */}
      <Suspense fallback={SECTIONS[0]!.content}>
        <UrlTabs
          param={INTELLIGENCE_TAB_PARAM}
          ariaLabel={`${navWord("intelligence")} sections`}
          tabs={SECTIONS}
        />
      </Suspense>
    </PageShell>
  );
}
