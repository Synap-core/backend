"use client";

/**
 * Two quiet lines of an import's review, each one rung from the default view:
 * the import's quality (one line, its findings behind a disclosure) and, on
 * a card the import changed, why it changed it (one disclosure).
 */
import { Accordion, AccordionItem } from "@heroui/react";
import type { ImportChange } from "@synap-core/types/imports";
import { DISCLOSURE_INDICATOR_PROPS } from "../../_lib/object/disclosure";
import { proposalPageT } from "./copy";
import type { ImportQualityView } from "./import-review-model";

const TRIGGER = {
  ...DISCLOSURE_INDICATOR_PROPS.classNames,
  trigger: "py-1",
  content: "pt-0 pb-2",
};

/** The import's score as the pod filed it; its findings open on demand. */
export function ImportQualityLine({ quality }: { quality: ImportQualityView }) {
  const t = proposalPageT();
  if (quality.findings.length === 0) {
    return (
      <p data-import-quality="" className="text-[12.5px] text-foreground/70">
        {quality.summary}
      </p>
    );
  }
  return (
    <div data-import-quality="">
      <Accordion className="px-0" variant="light">
        <AccordionItem
          key="quality"
          aria-label={quality.summary}
          {...DISCLOSURE_INDICATOR_PROPS}
          classNames={TRIGGER}
          title={
            <span className="text-[12.5px] text-foreground/70">
              {quality.summary}
              <span className="text-foreground/55">
                {" · "}
                {t("import.quality.findings", { n: quality.findings.length })}
              </span>
            </span>
          }
        >
          <ul
            data-import-findings=""
            className="flex flex-col gap-1 text-[12.5px] text-foreground/75"
          >
            {quality.findings.map((f) => (
              <li key={f.id}>{f.message}</li>
            ))}
          </ul>
        </AccordionItem>
      </Accordion>
    </div>
  );
}

/** One card's "why the import changed this", closed until asked. */
export function ChangedByNote({
  changes,
}: {
  changes: readonly ImportChange[];
}) {
  const t = proposalPageT();
  if (changes.length === 0) return null;
  return (
    <div data-import-changed-by="">
      <Accordion className="px-0" variant="light">
        <AccordionItem
          key="changed"
          aria-label={t("import.changedBy")}
          {...DISCLOSURE_INDICATOR_PROPS}
          classNames={TRIGGER}
          title={
            <span className="text-[12px] text-foreground/60">
              {t("import.changedBy")}
            </span>
          }
        >
          <ul className="flex flex-col gap-1 text-[12.5px] text-foreground/75">
            {changes.map((c) => (
              <li key={c.rule} data-change-rule={c.rule}>
                {c.why}
              </li>
            ))}
          </ul>
        </AccordionItem>
      </Accordion>
    </div>
  );
}
