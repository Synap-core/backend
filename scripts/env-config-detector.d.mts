/** Types for env-config-detector.mjs — see that file for what it counts and what it cannot see. */

export const EXCLUDED_PACKAGES: Record<string, string>;

export const SCHEMA_INFRA_TYPES: string[];

export const SCHEMA_INFRA_FLAGS: string[];

export const RUNTIME_DOORS: { file: string; constName: string; why: string }[];

export const ALLOW_CLASSES: Record<
  string,
  { why: string; names: string[]; paths?: RegExp }
>;

export type SchemaInfra = {
  exact: Set<string>;
  prefixes: string[];
  keys: Set<string>;
};

export function listRoots(repo: string): string[];

export function schemaInfra(repo: string): SchemaInfra;

export function runtimeFloorNames(repo: string): Map<string, string>;

export function classify(
  name: string,
  ctx: { schema: SchemaInfra; floor: Map<string, string> },
  rel?: string
): string | null;

export function countEnvReads(
  fileName: string,
  text: string,
  external?: Map<string, number>
): {
  reads: Record<string, number>;
  helpers: string[];
  exportedHelpers: Record<string, number>;
};

export function listScannedFiles(roots: string[]): string[];

export function scanEnvConfig(
  repo: string,
  opts?: {
    roots?: string[];
    schema?: SchemaInfra;
    floor?: Map<string, string>;
  }
): {
  files: number;
  roots: string[];
  total: number;
  counted: Map<string, Record<string, number>>;
  allowed: Record<string, Record<string, number>>;
  reads: Record<string, number>;
  sites: Record<string, string[]>;
  exportedHelpers: Record<string, string[]>;
};
