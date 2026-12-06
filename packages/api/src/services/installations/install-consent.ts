/**
 * What a person consents to when a tool goes on one of their computers
 * (decision 8023c577: one install flow, step "consent"): read from the
 * capability's computer blocks, never re-typed by a surface.
 *
 *   systems      per system it installs on: what is installed or downloaded
 *                (a package by its manager, a download by where it comes
 *                from, a script by its name). Pinned downloads and scripts
 *                say so.
 *   folders      `permissions.filesystem`: each path, read or read-write; a
 *                path that is a `{setting:<key>}` names the setting, so the
 *                surface can show the folder the person typed.
 *   network      hosts it may reach (`*` = any host).
 *   devices      camera, microphone, gpu, screen.
 *   loginItem    the ONE program it starts at sign-in, by its DERIVED name
 *                (`loginItemName`, never declared), and the systems it is
 *                declared for.
 *   postInstall  per system, the steps the person does once it is installed.
 *
 * A computer block that does not pass the contract is a `problem` (with its
 * words), never read as "nothing to consent to". Structured data only: the
 * surface words it (pod admin's catalogs). Pure.
 */

import { createHash } from "node:crypto";
import { stableStringify } from "../../utils/stable-stringify.js";
import {
  CapabilityComputerSpecSchema,
  COMPUTER_OSES,
  issueLines,
  loginItemName,
  settingRefs,
  type ComputerOs,
} from "@synap-core/types/capability-manifest";

export type ConsentStep =
  | {
      kind: "package";
      /** The package manager that installs it. */
      manager: "brew" | "apt" | "dnf" | "winget" | "uv" | "pip" | "npm";
      name: string;
      /** A step that REMOVES a package (an install that replaces one). */
      removes: boolean;
    }
  | {
      kind: "download";
      what: "model" | "binary" | "archive" | "file";
      /** The host and file of its https url, or the model's id on its hub. */
      from: string;
      sizeMb: number | null;
      /** Checked against its sha256 before it is used. */
      pinned: boolean;
    }
  | {
      kind: "script";
      /** The script's file name; it is shown to the person before it runs. */
      name: string;
    };

export interface InstallConsent {
  systems: Array<{ os: ComputerOs; steps: ConsentStep[] }>;
  folders: Array<{
    path: string;
    /** The setting the path is, when it is exactly `{setting:<key>}`. */
    settingKey: string | null;
    access: "r" | "rw";
  }>;
  network: string[];
  devices: string[];
  loginItem: {
    name: string;
    systems: ComputerOs[];
    restart: "never" | "on-failure" | "always";
  } | null;
  postInstall: Array<{ os: ComputerOs; steps: string[]; url: string | null }>;
  /** Why the blocks cannot be read (they fail the contract); null when fine. */
  problem: string | null;
}

const EMPTY: Omit<InstallConsent, "problem"> = {
  systems: [],
  folders: [],
  network: [],
  devices: [],
  loginItem: null,
  postInstall: [],
};

/** "example.com/SynapRecorder.zip" from an https url; the url when it does not parse. */
function hostAndFile(url: string): string {
  try {
    const u = new URL(url);
    const file = u.pathname.split("/").filter(Boolean).pop();
    return file ? `${u.host}/${file}` : u.host;
  } catch {
    return url;
  }
}

type ParsedStep = {
  kind: string;
  package?: string;
  id?: string;
  action?: string;
  what?: "model" | "binary" | "archive" | "file";
  url?: string;
  sha256?: string;
  sizeMb?: number;
  name?: string;
};

function consentStep(step: ParsedStep): ConsentStep {
  if (step.kind === "download")
    return {
      kind: "download",
      what: step.what ?? "file",
      from: step.url ? hostAndFile(step.url) : (step.id ?? ""),
      sizeMb: step.sizeMb ?? null,
      pinned: !!step.sha256,
    };
  if (step.kind === "script") return { kind: "script", name: step.name ?? "" };
  return {
    kind: "package",
    manager: step.kind as Extract<ConsentStep, { kind: "package" }>["manager"],
    name: step.package ?? step.id ?? "",
    removes: step.action === "uninstall" || step.action === "tool-uninstall",
  };
}

/**
 * The consent facts of one capability's computer blocks (`manifest`, as
 * stored on the pod or read from the catalog), for `capabilityKey` (the
 * login item's name is derived from it).
 */
export function installConsentFor(
  capabilityKey: string,
  manifest: Record<string, unknown> | null | undefined
): InstallConsent {
  if (!manifest) return { ...EMPTY, problem: null };
  const parsed = CapabilityComputerSpecSchema.safeParse(manifest);
  if (!parsed.success)
    return { ...EMPTY, problem: issueLines(parsed.error).join("; ") };
  const spec = parsed.data;

  const systems: InstallConsent["systems"] = [];
  for (const os of COMPUTER_OSES) {
    const block = spec.install?.[os] as { steps: ParsedStep[] } | undefined;
    if (block) systems.push({ os, steps: block.steps.map(consentStep) });
  }

  const folders = (spec.permissions?.filesystem ?? []).map((f) => {
    const refs = settingRefs(f.path);
    const whole = refs.length === 1 && f.path.trim() === `{setting:${refs[0]}}`;
    return {
      path: f.path,
      settingKey: whole ? refs[0]! : null,
      access: f.access,
    };
  });

  let loginItem: InstallConsent["loginItem"] = null;
  if (spec.loginItem) {
    const declared = (["darwin", "linux"] as const).filter(
      (os) => spec.loginItem?.[os]
    );
    const name = loginItemName(capabilityKey);
    const first = spec.loginItem[declared[0]!];
    if (name && first)
      loginItem = {
        name,
        systems: declared,
        restart: first.restart ?? "on-failure",
      };
    else if (!name)
      return {
        ...EMPTY,
        problem: `its key cannot name a login item (${capabilityKey})`,
      };
  }

  const postInstall: InstallConsent["postInstall"] = [];
  for (const os of COMPUTER_OSES) {
    const p = spec.postInstall?.[os];
    if (p) postInstall.push({ os, steps: p.steps, url: p.url ?? null });
  }

  return {
    systems,
    folders,
    network: spec.permissions?.network ?? [],
    devices: spec.permissions?.devices ?? [],
    loginItem,
    postInstall,
    problem: null,
  };
}

/**
 * Which definition a consent was read from: the SHA-256 of the computer
 * blocks as stored (keys sorted, so a re-serialized copy reads the same).
 * The surface sends back the digest of the card it showed, and the ask is
 * refused when the blocks it would install are not those any more: what
 * the person agreed to is what is installed.
 */
export function definitionDigestOf(
  manifest: Record<string, unknown> | null | undefined
): string {
  return createHash("sha256")
    .update(stableStringify(manifest ?? null))
    .digest("hex");
}
