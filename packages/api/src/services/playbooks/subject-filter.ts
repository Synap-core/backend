/**
 * Each playbook's stored `subjectProfile.filter` against ONE record, for every
 * surface that offers "run this on this record" (the entity action strip,
 * capture's route suggestions) and for binding a session to a process. Read by
 * the find step's own reader and the one filter compiler, so a playbook is
 * offered on exactly the records its scheduled runs would take.
 *
 * `unreadable`: the filter cannot be read, and the caller decides (the strip
 * and the binding leave the playbook out; ranking keeps it). A failed read
 * throws. The caller has already found the record readable for `userId`.
 */
import { recordClausesMet } from "@synap/jobs/utils/record-clause.js";
import {
  QueryFilterParseError,
  readStoredFilter,
} from "@synap/jobs/utils/stored-filter-words.js";

export type SubjectFilterVerdict = "pass" | "fail" | "unreadable";

interface FilteredPlaybook {
  id: string;
  subjectProfile: unknown;
}

function filterOf(p: FilteredPlaybook): { filter?: unknown; kind?: string } {
  const sp = p.subjectProfile as {
    filter?: unknown;
    profileSlug?: unknown;
  } | null;
  return {
    filter: sp?.filter,
    ...(typeof sp?.profileSlug === "string" ? { kind: sp.profileSlug } : {}),
  };
}

/** The verdict of every playbook handed over: no filter passes, with no read. */
export async function subjectFilterVerdicts(input: {
  recordId: string;
  userId: string;
  playbooks: readonly FilteredPlaybook[];
}): Promise<Map<string, SubjectFilterVerdict>> {
  const verdicts = new Map<string, SubjectFilterVerdict>();
  const asks = input.playbooks.flatMap((p) => {
    const { filter, kind } = filterOf(p);
    try {
      const stored = readStoredFilter(filter);
      verdicts.set(p.id, stored.length > 0 ? "fail" : "pass");
      if (stored.length === 0) return [];
      return [
        {
          id: p.id,
          clause: { stored, ...(kind ? { kind } : {}) },
          createdBy: input.userId,
          workspaceId: null,
          // Shown to `userId` alone, who reads it (this file's doc).
          readable: true as const,
        },
      ];
    } catch (err) {
      if (!(err instanceof QueryFilterParseError)) throw err;
      verdicts.set(p.id, "unreadable");
      return [];
    }
  });
  const met = await recordClausesMet({
    recordIds: [input.recordId],
    asks,
    onRefused: (id) => void verdicts.set(id, "unreadable"),
  });
  for (const id of met.get(input.recordId) ?? []) verdicts.set(id, "pass");
  return verdicts;
}
