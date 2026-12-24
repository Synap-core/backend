/**
 * Fixtures of the install flow's tests (not shipped: imported only by
 * `*.test.ts(x)`): a settings declaration with one field of every type (the
 * screen recorder's, plus a list of objects and the size, duration, app and
 * location of wave d7da2a59), and an installation row as
 * `installations.list` returns it.
 */
import type { SettingsDeclaration } from "@synap-core/types/capability-manifest";
import type { InstallationRow } from "./model";

/** One field of every type, the screen recorder's plus a list of objects. */
export const DECL: SettingsDeclaration = {
  version: 2,
  fields: [
    {
      key: "apps",
      label: "Apps to record",
      type: "list",
      items: { type: "choice" },
      choicesFrom: { recipe: "list-apps" },
    },
    { key: "storage", label: "Storage folder", type: "folder", required: true },
    {
      key: "mode",
      label: "Mode",
      type: "choice",
      options: [
        { value: "all", label: "Record everything" },
        { value: "buffer", label: "Keep a rolling buffer" },
      ],
      default: "all",
    },
    {
      key: "spoolLimitMb",
      label: "Local spool limit (MB)",
      type: "number",
      integer: true,
      min: 500,
      max: 100000,
      default: 5000,
    },
    { key: "label", label: "Label", type: "text" },
    { key: "paused", label: "Start paused", type: "boolean", default: false },
    {
      key: "screen",
      label: "Screen",
      type: "choice",
      choicesFrom: { recipe: "list-apps" },
      default: "main",
    },
    {
      key: "kinds",
      label: "Kinds",
      type: "list",
      items: { type: "choice" },
      options: [{ value: "video" }, { value: "audio" }],
    },
    {
      key: "keepFree",
      label: "Keep free",
      type: "size",
      unit: "GB",
      boundBy: "freeSpace",
      default: 5_000_000_000,
    },
    {
      key: "buffer",
      label: "Buffer",
      type: "duration",
      unit: "minutes",
      default: 1800,
    },
    {
      key: "front",
      label: "Front app",
      type: "app",
      options: [{ value: "com.apple.mail", label: "Mail" }],
    },
    {
      key: "storeOn",
      label: "Store recordings on",
      type: "location",
      engine: { setting: "storage" },
    },
    {
      key: "rules",
      label: "Rules",
      type: "list",
      items: {
        type: "object",
        fields: [
          { key: "app", label: "App", type: "text" },
          { key: "keep", label: "Keep", type: "boolean" },
        ],
      },
    },
  ],
};

export function row(over: Partial<InstallationRow> = {}): InstallationRow {
  return {
    id: "i-1",
    computerId: "pc-1",
    computerName: "Studio Mac",
    capabilityKey: "screen-recorder",
    kind: "tool",
    status: "installed",
    statusDetail: null,
    desiredState: "installed",
    desiredVersion: "1.2.0",
    approvedAt: null,
    observedVersion: "1.2.0",
    observedOs: "darwin",
    observedArch: "arm64",
    verifiedAt: "2026-12-05T10:00:00.000Z",
    health: "ok",
    healthDetail: null,
    settings: {},
    postInstall: null,
    postInstallProblem: null,
    toolState: null,
    waiting: null,
    updatedAt: "2026-12-05T10:00:00.000Z",
    ...over,
  } as InstallationRow;
}
