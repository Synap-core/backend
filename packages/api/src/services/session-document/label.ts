/**
 * The reserved `artifacts.props.expectedLabel` that marks THE session document.
 * A dependency-free leaf so the access layer (`sessionDocumentReadableWhere`)
 * can name it without importing the session-document service.
 */
export const SESSION_DOCUMENT_LABEL = "session-document";

/** Only the pod marks a session's own report: no caller names this label. */
export const RESERVED_OUTPUT_LABEL_REFUSAL =
  "This output label is reserved for the session's own report. Use another one.";

/** Is this the reserved label, however it is spelled? */
export function isReservedOutputLabel(label: unknown): boolean {
  return (
    typeof label === "string" &&
    label.trim().toLowerCase() === SESSION_DOCUMENT_LABEL
  );
}

/** Do these `artifacts.props` carry the reserved label? */
export function propsHoldReservedLabel(props: unknown): boolean {
  return (
    !!props &&
    typeof props === "object" &&
    isReservedOutputLabel((props as Record<string, unknown>).expectedLabel)
  );
}
