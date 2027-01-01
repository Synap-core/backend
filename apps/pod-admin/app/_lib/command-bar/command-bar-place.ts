/**
 * Where the command bar sits and how the field drawn before its cell looks.
 * One source for the three that draw there, so a hand-over does not move: the
 * cell's overlay (`command-bar-frame.tsx`), the field while the cell starts
 * (`command-bar-starting.tsx`), and the field drawn before the page's own
 * scripts run (`early-bar.ts`). No "use client": the server layout reads it.
 *
 * The approved prototype's scrim (the page's own background at 55%, a 2px
 * blur), 9vh from the top, 640px wide.
 */
export const COMMAND_BAR_OVERLAY_CLASS =
  "fixed inset-0 z-[60] flex items-start justify-center bg-[color:color-mix(in_srgb,var(--synap-background)_55%,transparent)] backdrop-blur-[2px] pt-[9vh]";
export const COMMAND_BAR_BOX_CLASS = "relative w-[min(640px,92vw)]";

export const COMMAND_BAR_FIELD_CLASS = "w-full bg-transparent outline-none";

export const COMMAND_BAR_FIELD_BOX_STYLE = {
  background: "var(--synap-background-surface)",
  color: "var(--synap-color)",
  fontFamily: "var(--synap-font-body)",
  borderRadius: "var(--synap-radius-container)",
  boxShadow: "var(--synap-theme-shadow-base)",
  border: "1px solid var(--synap-border-color)",
  padding: "var(--synap-space-300)",
} as const;
export const COMMAND_BAR_FIELD_STYLE = {
  fontSize: "var(--synap-text-md)",
  color: "inherit",
} as const;
export const COMMAND_BAR_FIELD_NOTE_STYLE = {
  marginTop: "var(--synap-space-200)",
  fontSize: "var(--synap-text-sm)",
  color: "var(--synap-muted)",
} as const;
