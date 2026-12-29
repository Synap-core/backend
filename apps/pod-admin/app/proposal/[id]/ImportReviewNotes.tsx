"use client";

/**
 * Quiet lines of an import's review, each one rung from the default view:
 * the import's quality (one line, its findings behind a disclosure), the
 * passages it left out (one line, the list behind it) and, on a card the
 * import changed, why it changed it (one disclosure).
 */
import { useState } from "react";
import { Accordion, AccordionItem, Button } from "@heroui/react";
import { ShieldAlert } from "lucide-react";
import type { ImportChange } from "@synap-core/types/imports";
import { DISCLOSURE_INDICATOR_PROPS } from "../../_lib/object/disclosure";
import { proposalPageT } from "./copy";
import type {
  ImportLeftOutItem,
  ImportQualityView,
  readImportLeftOut,
} from "./import-review-model";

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
      <p data-import-quality="" className="type-meta text-foreground/70">
        {quality.summary}
      </p>
    );
  }
  const blocked = quality.findings.some((f) => f.severity === "blocker");
  return (
    <div data-import-quality="">
      <Accordion className="px-0" variant="light">
        <AccordionItem
          key="quality"
          aria-label={
            blocked
              ? `${t("import.quality.blocker")} · ${quality.summary}`
              : quality.summary
          }
          {...DISCLOSURE_INDICATOR_PROPS}
          classNames={TRIGGER}
          title={
            <span className="type-meta text-foreground/70">
              {blocked && (
                <ShieldAlert
                  data-import-blocker=""
                  aria-label={t("import.quality.blocker")}
                  className="mr-1.5 inline h-3.5 w-3.5 align-[-2px] text-status-down"
                />
              )}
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
            className="flex flex-col gap-1 type-meta text-foreground/75"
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

/** Left-out passages drawn before "Show all N". */
export const LEFT_OUT_SHOWN = 8;

function LeftOutHead({ item }: { item: ImportLeftOutItem }) {
  return (
    <span className="flex min-w-0 flex-col break-words">
      <span className="type-caption text-foreground/85">{item.title}</span>
      <span className="type-meta text-foreground/70">{item.reason}</span>
      <span className="type-meta text-foreground/55">{item.file}</span>
    </span>
  );
}

/** One left-out passage; its text opens on demand. */
function LeftOutRow({ item }: { item: ImportLeftOutItem }) {
  if (item.text === null) return <LeftOutHead item={item} />;
  return (
    <Accordion className="px-0" variant="light">
      <AccordionItem
        key="passage"
        aria-label={item.title}
        {...DISCLOSURE_INDICATOR_PROPS}
        classNames={TRIGGER}
        title={<LeftOutHead item={item} />}
      >
        <p className="whitespace-pre-wrap break-words type-meta text-foreground/75">
          {item.text}
        </p>
      </AccordionItem>
    </Accordion>
  );
}

/** The passages the import left out: one closed line, the list behind it. */
export function ImportLeftOut({
  leftOut,
}: {
  leftOut: NonNullable<ReturnType<typeof readImportLeftOut>>;
}) {
  const [all, setAll] = useState(false);
  const t = proposalPageT();
  const count = t("import.leftOut.count", { n: leftOut.count });
  const shown = all ? leftOut.items : leftOut.items.slice(0, LEFT_OUT_SHOWN);
  return (
    <div data-import-left-out="">
      <Accordion className="px-0" variant="light">
        <AccordionItem
          key="leftOut"
          aria-label={count}
          {...DISCLOSURE_INDICATOR_PROPS}
          classNames={TRIGGER}
          title={<span className="type-meta text-foreground/70">{count}</span>}
        >
          <ul className="flex flex-col divide-y divide-foreground/[0.05]">
            {shown.map((item, i) => (
              <li key={i} className="py-1.5">
                <LeftOutRow item={item} />
              </li>
            ))}
          </ul>
          {leftOut.items.length > shown.length && (
            <Button
              size="sm"
              variant="light"
              className="px-1 type-meta text-foreground/65"
              onPress={() => setAll(true)}
            >
              {t("import.leftOut.showAll", { n: leftOut.items.length })}
            </Button>
          )}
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
            <span className="type-meta text-foreground/60">
              {t("import.changedBy")}
            </span>
          }
        >
          <ul className="flex flex-col gap-1 type-meta text-foreground/75">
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
