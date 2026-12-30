"use client";

/**
 * `AdvancedPanel` — the machine detail of an object, titled "Details", last on
 * the page and collapsed (prior-art rule: "Advanced last and collapsed"). Ids in mono, each
 * copyable; the raw record as JSON with one copy; and an optional explanation
 * slot (a `diagnose` answer to "why is this failing?").
 *
 * Never the place for a decision: everything here is for pasting into a
 * message to whoever runs the pod, or for an agent reading over a shoulder.
 */

import { useMemo, type ReactNode } from "react";
import { Accordion, AccordionItem } from "@heroui/react";
import { useConsoleRole } from "../../(admin)/components/side-nav-role";
import { CopyButton } from "../copy-button";
import { DISCLOSURE_INDICATOR_PROPS } from "./disclosure";
import { useT } from "../../../lib/i18n/locale-provider";
import { en, fr } from "./details-copy";

const CATALOGS = { en, fr };

export interface AdvancedId {
  label: string;
  value: string;
}

/** Pretty JSON for the raw panel; a value JSON cannot hold reads as its string. */
function rawJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

export function AdvancedPanel({
  ids,
  raw,
  explanation,
  title,
}: {
  ids: AdvancedId[];
  /** The record as the pod returned it. Omitted → no raw section. */
  raw?: unknown;
  /** A plain-language diagnosis, when one exists. */
  explanation?: ReactNode;
  /** Its name; "Details" when omitted. */
  title?: string;
}) {
  const t = useT(CATALOGS);
  const name = title ?? t("details.title");
  const json = useMemo(() => (raw === undefined ? null : rawJson(raw)), [raw]);
  return (
    <Accordion className="px-0" variant="light">
      <AccordionItem
        key="advanced"
        aria-label={name}
        {...DISCLOSURE_INDICATOR_PROPS}
        /* Quiet and tight: machine detail is the last thing on a page, never
           a section the eye stops on (founder, 29 Nov 2026: "too much margin
           … a smaller text … we don't need it to be seen as much"). */
        classNames={{
          ...DISCLOSURE_INDICATOR_PROPS.classNames,
          trigger: "py-1.5",
          content: "pt-0 pb-2",
        }}
        title={<span className="type-meta text-foreground/55">{name}</span>}
      >
        <div className="flex flex-col gap-4 pb-2">
          {explanation && (
            <div className="type-caption leading-relaxed text-foreground/80">
              {explanation}
            </div>
          )}
          {ids.length > 0 && (
            <dl className="flex flex-col gap-2">
              {ids.map((id) => (
                <div
                  key={id.label}
                  className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1"
                >
                  <div className="flex min-w-0 flex-col">
                    <dt className="type-label font-medium uppercase tracking-[0.04em] text-foreground/65">
                      {id.label}
                    </dt>
                    <dd className="min-w-0 break-all font-mono type-meta text-foreground/85">
                      {id.value}
                    </dd>
                  </div>
                  <CopyButton
                    text={id.value}
                    label={t("details.copy")}
                    copiedLabel={t("details.copied")}
                    variant="light"
                    ariaLabel={t("details.copyNamed", { name: id.label })}
                  />
                </div>
              ))}
            </dl>
          )}
          {json !== null && (
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <p className="type-label font-medium uppercase tracking-[0.04em] text-foreground/65">
                  {t("details.raw")}
                </p>
                <CopyButton
                  text={json}
                  label={t("details.copyJson")}
                  copiedLabel={t("details.copied")}
                  variant="light"
                  ariaLabel={t("details.copyJsonAria")}
                />
              </div>
              <pre className="max-h-80 overflow-auto rounded-lg bg-foreground/[0.04] p-3 font-mono type-meta leading-relaxed text-foreground/80 ring-1 ring-inset ring-foreground/10">
                {json}
              </pre>
            </div>
          )}
        </div>
      </AccordionItem>
    </Accordion>
  );
}

/**
 * `AdvancedPanel` for a request under review: ids and raw JSON are for the
 * person who runs the pod, so a member (a non-technical employee, and an
 * admin previewing as one) never sees it (founder, 29 Nov 2026). The role is
 * the console role every page already carries (`useConsoleRole`); outside a
 * provider it is "member", so the panel stays hidden by default.
 */
export function AdminAdvancedPanel(props: Parameters<typeof AdvancedPanel>[0]) {
  if (useConsoleRole() !== "admin") return null;
  return <AdvancedPanel {...props} />;
}
