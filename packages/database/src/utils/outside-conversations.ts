/**
 * HOW AN OUTSIDE CHANNEL IS TREATED: the ONE place that answers it. The channel
 * read rule (`channel-visibility.ts`) asks this and knows no source by name, so
 * every door that asks the rule follows. Today the answer is the default below;
 * a space's own answer comes in here, and nowhere else (founder, 2026-12-26: "we
 * have a default, but it can be overridden").
 *
 * THE DEFAULT (decision eff3f76e, "Only what is shared"):
 *   - a conversation with somebody outside (mail, LinkedIn, Telegram, an
 *     imported chat): whoever has it, and whom they add;
 *   - a meeting's transcript: filed on a MEETING, whoever reads the meeting;
 *     filed on anything else (a client above all), as a conversation; not filed
 *     yet, its space;
 *   - a room of a Discord SERVER: linked to a record, whoever reads the record;
 *     else its space, or the pod when it has none.
 */
import { and, eq, exists, sql as drizzleSql, type SQL } from "drizzle-orm";
import { QueryBuilder } from "drizzle-orm/pg-core";
import { channels, ChannelType } from "../schema/channels.js";
import { entities } from "../schema/entities.js";
import { profiles } from "../schema/profiles.js";
import type { db as Db } from "../client-pg.js";

/** Subqueries only, never executed on their own. */
const qb = new QueryBuilder();

/** The outside tools whose channels hold a meeting's transcript. */
const MEETING_TRANSCRIPT_SOURCES = ["fireflies"] as const;

/** The kind a meeting is kept as (`meeting` is a role an event wears). */
const MEETING_KIND = "event";

/**
 * `with_who_has_it`: its owner and its roster. `with_the_space`: also who
 * belongs to its workspace (with none, the pod's). `with_the_record`: also who
 * reads the record it is filed on, whatever its workspace.
 */
export type OutsideTreatment =
  "with_who_has_it" | "with_the_space" | "with_the_record";

/** The record the channel is filed on is a meeting. */
function onAMeeting(): SQL {
  return exists(
    qb
      .select({ one: drizzleSql`1` })
      .from(entities)
      .leftJoin(profiles, eq(profiles.id, entities.profileId))
      .where(
        and(
          eq(entities.id, channels.contextObjectId),
          drizzleSql`coalesce(${profiles.slug}, ${entities.type}) = ${MEETING_KIND}`
        )
      )
  );
}

/**
 * The row's treatment, over `channels`. NULL for a channel that is not an
 * outside one; `with_who_has_it` for whatever is not named (fail closed). A
 * server room carries its server's id (`guildId`, written by the bridge's
 * ingest); a direct message never has one, and is marked `dm`.
 */
export function outsideTreatment(): SQL<OutsideTreatment | null> {
  const on = drizzleSql`coalesce(${channels.contextObjectType} = 'entity', false)`;
  const serverRoom = drizzleSql`${channels.externalSource} = 'discord' and (${channels.metadata} -> 'external' ->> 'guildId') is not null and (${channels.metadata} -> 'external' ->> 'kind') is distinct from 'dm'`;
  const transcript = drizzleSql`${channels.externalSource} in (${drizzleSql.join(
    MEETING_TRANSCRIPT_SOURCES.map((s) => drizzleSql`${s}`),
    drizzleSql`, `
  )})`;
  return drizzleSql<OutsideTreatment | null>`(case
    when ${channels.channelType} <> ${ChannelType.EXTERNAL} then null
    when ${serverRoom} then case when ${on} then 'with_the_record' else 'with_the_space' end
    when ${transcript} and ${channels.contextObjectId} is null and ${channels.workspaceId} is not null then 'with_the_space'
    when ${transcript} and ${on} and ${onAMeeting()} then 'with_the_record'
    else 'with_who_has_it' end)`;
}

/** The row is an outside channel treated this way. Never NULL. */
export function treatedAs(treatment: OutsideTreatment): SQL {
  return drizzleSql`coalesce(${outsideTreatment()} = ${treatment}, false)`;
}

/**
 * Does this channel keep to whoever has it? Then so does what arrives in it
 * (its files belong to it). A channel that is not found does.
 */
export async function keepsToWhoHasIt(
  database: Pick<typeof Db, "select">,
  channelId: string
): Promise<boolean> {
  const [row] = await database
    .select({ closed: treatedAs("with_who_has_it") })
    .from(channels)
    .where(eq(channels.id, channelId))
    .limit(1);
  return row ? row.closed === true : true;
}
