/**
 * A template's labels: its items named in other languages (language packs,
 * contract "labels:", names only in v1). Shared by the definition a template
 * is applied with (`WorkspaceDefinitionInput.labels`) and what a space records
 * of each layer (`TemplateState.labels`, `TemplatePackEntry.labels`). Read on
 * the pod by ONE reader (`@synap/database` `template-labels.ts`).
 */

/** A kind's label: its singular, plural and grammar. */
export interface TemplateKindLabel {
  one: string;
  other?: string;
  gender?: "m" | "f";
  elides?: boolean;
}

/** A label: a word, or for a kind (`profiles.<slug>`) its {@link TemplateKindLabel}. */
export type TemplateLabelValue = string | TemplateKindLabel;

/** language → key → label. */
export type TemplateLabels = Partial<
  Record<string, Record<string, TemplateLabelValue>>
>;
