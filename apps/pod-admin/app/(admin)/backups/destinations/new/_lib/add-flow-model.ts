/**
 * Backups › Add a destination (ui-design 59dd5907 variant A rev. 2, finding
 * 813e3a59): one question per step. Pure: the steps, what each may go on
 * with, and the input the doors take.
 *
 *   1 where    the kind of place (the two that work end to end today);
 *   2 details  its NAME first (the one Backups and Settings show), then how
 *              to reach it;
 *   3 test     backups.testDestination: passed (maybe with the can-delete
 *              warning) or failed; nothing is saved before "Make the first
 *              copy";
 *   4 copy     backups.addDestination + backups.copyNow: it exists, so no
 *              Back.
 */
import type { inferRouterInputs, inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "@synap-core/api-types";

type In = inferRouterInputs<AppRouter>["backups"];
type Out = inferRouterOutputs<AppRouter>["backups"];
export type DestinationInput = In["testDestination"];
export type TestAnswer = Out["testDestination"];
export type CopyResult = NonNullable<Out["getPlan"]["results"]>[string];

export type Kind = "s3" | "rest";
export type Step = "where" | "details" | "test" | "copy";

/**
 * The providers step 2 offers, each with the name it suggests and where its
 * endpoint is shown. One S3 door for all of them: only the endpoint differs.
 */
export const PROVIDERS = [
  {
    key: "r2",
    name: "Cloudflare R2",
    endpoint: "https://<account id>.r2.cloudflarestorage.com",
  },
  {
    key: "b2",
    name: "Backblaze B2",
    endpoint: "https://s3.<region>.backblazeb2.com",
  },
  {
    key: "scaleway",
    name: "Scaleway",
    endpoint: "https://s3.fr-par.scw.cloud",
  },
  { key: "aws", name: "AWS S3", endpoint: "https://s3.<region>.amazonaws.com" },
  {
    key: "wasabi",
    name: "Wasabi",
    endpoint: "https://s3.<region>.wasabisys.com",
  },
  { key: "other", name: "", endpoint: "https://" },
] as const;
export type ProviderKey = (typeof PROVIDERS)[number]["key"];

export interface Draft {
  kind: Kind | null;
  name: string;
  provider: ProviderKey;
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  url: string;
  username: string;
  password: string;
}

export const EMPTY_DRAFT: Draft = {
  kind: null,
  name: "",
  provider: "r2",
  endpoint: "",
  bucket: "",
  accessKeyId: "",
  secretAccessKey: "",
  url: "",
  username: "",
  password: "",
};

/** Choosing a kind suggests a name; a name the person typed is kept. */
export function chooseKind(
  d: Draft,
  kind: Kind,
  defaultServerName: string
): Draft {
  const suggested =
    kind === "s3"
      ? (PROVIDERS.find((p) => p.key === d.provider)?.name ?? "")
      : defaultServerName;
  return { ...d, kind, name: d.name.trim() ? d.name : suggested };
}

/** Changing provider renames only a name that was the previous suggestion. */
export function chooseProvider(d: Draft, provider: ProviderKey): Draft {
  const before = PROVIDERS.find((p) => p.key === d.provider)?.name ?? "";
  const after = PROVIDERS.find((p) => p.key === provider)?.name ?? "";
  return {
    ...d,
    provider,
    name: !d.name.trim() || d.name === before ? after : d.name,
  };
}

const isUrl = (u: string) => /^https?:\/\/[^\s/@]+[^\s@]*$/.test(u.trim());

/** Step 2 may go to the test: every field the door needs, plausibly. */
export function canTest(d: Draft): boolean {
  if (!d.name.trim() || d.name.trim().length > 80) return false;
  if (d.kind === "s3")
    return (
      isUrl(d.endpoint) &&
      !d.endpoint.includes("<") &&
      /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(d.bucket.trim()) &&
      d.accessKeyId.trim().length > 0 &&
      d.secretAccessKey.length > 0
    );
  if (d.kind === "rest")
    return (
      isUrl(d.url) && d.username.trim().length > 0 && d.password.length > 0
    );
  return false;
}

/** What the doors take (null until step 2 is complete). */
export function inputOf(d: Draft): DestinationInput | null {
  if (!canTest(d)) return null;
  return d.kind === "s3"
    ? {
        kind: "s3",
        endpoint: d.endpoint.trim(),
        bucket: d.bucket.trim(),
        prefix: "pod",
        region: null,
        accessKeyId: d.accessKeyId.trim(),
        secretAccessKey: d.secretAccessKey,
      }
    : {
        kind: "rest",
        url: d.url.trim(),
        username: d.username.trim(),
        password: d.password,
      };
}

/** The first copy's state, from the destination's line in results.json. */
export type CopyState = "running" | "done" | "failed" | "unknown";
export function copyStateOf(
  results: Record<string, CopyResult> | null | undefined,
  id: string,
  askedAt: string
): CopyState {
  if (results === null) return "unknown";
  const r = results?.[id];
  if (!r || Date.parse(r.at) < Date.parse(askedAt)) return "running";
  return r.status === "ok" ? "done" : "failed";
}

export const BACKUPS_HREF = "/backups";
export const SETTINGS_HREF = "/backups/settings";
