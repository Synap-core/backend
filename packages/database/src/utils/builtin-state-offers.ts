/**
 * What a start could not decide about a built-in type's states, offered to a
 * person (Synap's defaults page): a part (category, approval mark) where the
 * pod differs from Synap's and nothing proves the person did not choose it.
 * Read from the record a start keeps on the field (`systemStatesOffered`);
 * a yes writes Synap's value once, a no is kept (`systemStatesDeclined`) and
 * never offered again. Pod-wide: a built-in type belongs to the pod, not to a
 * space.
 */
import { and, eq } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type * as schema from "../schema/index.js";
import { profiles, ProfileScope } from "../schema/profiles.js";
import { profileProperties } from "../schema/profile-properties.js";
import { propertyDefs } from "../schema/property-defs.js";
import {
  buildStoredConstraints,
  readStoredEnumOptions,
  type StoredEnumOption,
} from "./property-enum.js";
import { statePartValue, type StatePart } from "./merge-template-states.js";
import { SYSTEM_LIFECYCLES } from "./ensure-system-lifecycles.js";
import {
  SYSTEM_STATES_DECLINED_KEY,
  SYSTEM_STATES_OFFERED_KEY,
} from "./system-needs.js";

type Db = PostgresJsDatabase<typeof schema>;

export interface BuiltinStateOffer {
  /** `profile.field.state.part`: what a person ticks or declines. */
  id: string;
  /** The kind's name, the state, the part, what it says here, what Synap says. */
  kind: string;
  state: string;
  part: string;
  now: string;
  next: string;
}

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];

async function defOf(db: Db, profileSlug: string, propertySlug: string) {
  const [row] = await db
    .select({
      kind: profiles.displayName,
      defId: propertyDefs.id,
      constraints: propertyDefs.constraints,
      uiHints: propertyDefs.uiHints,
    })
    .from(profiles)
    .innerJoin(profileProperties, eq(profileProperties.profileId, profiles.id))
    .innerJoin(
      propertyDefs,
      eq(propertyDefs.id, profileProperties.propertyDefId)
    )
    .where(
      and(
        eq(profiles.slug, profileSlug),
        eq(profiles.scope, ProfileScope.SYSTEM),
        eq(profiles.isActive, true),
        eq(propertyDefs.slug, propertySlug)
      )
    )
    .limit(1);
  return row;
}

/** The offers waiting on this pod's built-in types, none a person declined. */
export async function readBuiltinStateOffers(
  db: Db
): Promise<BuiltinStateOffer[]> {
  const out: BuiltinStateOffer[] = [];
  for (const decl of SYSTEM_LIFECYCLES) {
    const def = await defOf(db, decl.profileSlug, decl.propertySlug);
    if (!def) continue;
    const hints = (def.uiHints ?? {}) as Record<string, unknown>;
    const declined = new Set(strings(hints[SYSTEM_STATES_DECLINED_KEY]));
    const live =
      readStoredEnumOptions({
        constraints: (def.constraints ?? {}) as Record<string, unknown>,
        uiHints: hints,
      }) ?? [];
    for (const id of strings(hints[SYSTEM_STATES_OFFERED_KEY])) {
      if (declined.has(id)) continue;
      const at = id.lastIndexOf(".");
      const key = id.slice(0, at);
      const part = id.slice(at + 1) as StatePart;
      const mine = live.find((o) => o.key === key)?.[part];
      const theirs = (
        decl.options.find((o) => o.key === key) as
          Record<string, unknown> | undefined
      )?.[part];
      const now = mine === undefined ? "" : statePartValue(mine);
      const next = theirs === undefined ? "" : statePartValue(theirs);
      // Equal to what ships today: nothing to ask.
      if (now === next) continue;
      out.push({
        id: `${decl.profileSlug}.${decl.propertySlug}.${id}`,
        kind: def.kind,
        state: key,
        part,
        now,
        next,
      });
    }
  }
  return out;
}

/**
 * A person's answer. `accept` takes Synap's value (written once). A no is
 * recorded ONLY for an id the answer names as shown (`shown`: what the page
 * displayed) and did not tick: an answer that lists none records nothing, so
 * nobody refuses for ever what they never saw. An id offered and in neither
 * list stays offered. Ids no longer offered are ignored. Returns the counts.
 */
export async function answerBuiltinStateOffers(
  db: Db,
  input: { accept: readonly string[]; shown?: readonly string[] }
): Promise<{ taken: number; declined: number }> {
  let taken = 0;
  let declined = 0;
  const accept = new Set(input.accept);
  const shown = new Set([...(input.shown ?? []), ...input.accept]);
  for (const decl of SYSTEM_LIFECYCLES) {
    const offers = (await readBuiltinStateOffers(db)).filter((o) =>
      o.id.startsWith(`${decl.profileSlug}.${decl.propertySlug}.`)
    );
    if (offers.length === 0) continue;
    const def = await defOf(db, decl.profileSlug, decl.propertySlug);
    if (!def) continue;
    const stored = (def.constraints ?? {}) as Record<string, unknown>;
    const hints = (def.uiHints ?? {}) as Record<string, unknown>;
    let live = [
      ...(readStoredEnumOptions({ constraints: stored, uiHints: hints }) ?? []),
    ] as StoredEnumOption[];
    const said = new Set(strings(hints[SYSTEM_STATES_DECLINED_KEY]));
    const answered = new Set<string>();
    for (const o of offers) {
      const short = o.id.slice(
        `${decl.profileSlug}.${decl.propertySlug}.`.length
      );
      if (!shown.has(o.id)) continue;
      answered.add(short);
      if (accept.has(o.id)) {
        const template = decl.options.find((t) => t.key === o.state) as
          Record<string, unknown> | undefined;
        live = live.map((s) => {
          if (s.key !== o.state) return s;
          const next: Record<string, unknown> = { ...s };
          if (template?.[o.part] === undefined) delete next[o.part];
          else next[o.part] = template[o.part];
          return next as unknown as StoredEnumOption;
        });
        taken++;
      } else {
        said.add(short);
        declined++;
      }
    }
    const left = strings(hints[SYSTEM_STATES_OFFERED_KEY]).filter(
      (id) => !answered.has(id)
    );
    const nextHints = { ...hints };
    if (left.length > 0) nextHints[SYSTEM_STATES_OFFERED_KEY] = left;
    else delete nextHints[SYSTEM_STATES_OFFERED_KEY];
    if (said.size > 0) nextHints[SYSTEM_STATES_DECLINED_KEY] = [...said].sort();
    await db
      .update(propertyDefs)
      .set({
        constraints: buildStoredConstraints({
          constraints: stored,
          enumOptions: live,
        }),
        uiHints: nextHints,
        updatedAt: new Date(),
      })
      .where(eq(propertyDefs.id, def.defId));
  }
  return { taken, declined };
}
