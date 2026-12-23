/**
 * Google's sync kinds as DECLARED mappings (decision D7, plan 8b0929c2, W3a).
 *
 * These are the built-in mappings: what a Google tool row runs while its
 * `metadata.sync.kinds.<kind>` carries no `mapping` (every pod today, and the
 * pinned catalog). They are the exact JSON the nango-google manifest will carry
 * under `tools[].metadata.sync.kinds.<kind>.mapping`; once it does, the row's
 * declaration is read instead (`readKindMapping`).
 *
 * Plain data, no code: page maxes are each verb's `clampMax` in the template.
 */

import type { SyncKindMappingInput } from "./sync-mapping.js";

export const GOOGLE_EVENT_MAPPING: SyncKindMappingInput = {
  version: 1,
  shape: "event",
  form: "record",
  read: {
    verb: "calendar_list",
    collection: "events",
    pageMax: 250,
    params: {
      calendarId: "{source}",
      timeMin: "{windowStart}",
      timeMax: "{windowEnd}",
      maxResults: "{pageSize}",
      pageToken: "{pageToken}",
    },
    steadyParams: { updatedMin: "{since}" },
  },
  record: {
    id: "id",
    idProperty: "googleEventId",
    title: "summary",
    organizer: "organizer.displayName|organizer.email",
    // `singleEvents: true` lists each occurrence of a recurring event; they
    // share the series' `recurringEventId` and land as ONE record.
    series: { id: "recurringEventId" },
    url: "htmlLink",
    skipWhen: [{ path: "status", equals: "cancelled" }],
    start: "start.dateTime|start.date|start",
    end: "end.dateTime|end.date|end",
    allDay: { present: "start.date", absent: "start.dateTime" },
    location: "location",
    meetingUrl: "hangoutLink",
    description: "description",
    attendees: {
      list: "attendees",
      email: "email",
      name: "displayName",
      status: "responseStatus",
      skipWhen: [{ path: "self" }, { path: "resource" }],
    },
  },
  changeToken: null,
};

export const GOOGLE_CONTACT_MAPPING: SyncKindMappingInput = {
  version: 1,
  shape: "person",
  form: "contact",
  read: {
    verb: "contacts_list",
    collection: "contacts",
    pageMax: 1000,
    // The People API has no modified-since filter short of a sync token, so a
    // steady run re-reads the most recently modified contacts; the runner's
    // external-link match makes that idempotent.
    params: { maxResults: "{pageSize}", pageToken: "{pageToken}" },
  },
  record: {
    id: "resourceName",
    idProperty: "googleContactId",
    name: "names[metadata.primary?].displayName",
    email: "emailAddresses[metadata.primary?].value",
    phone: "phoneNumbers[metadata.primary?].value",
    jobTitle: "organizations[metadata.primary?].title",
  },
  changeToken: null,
};

/**
 * A Gmail thread lands as a channel with its messages (founder rule, 17 Dec
 * 2026: the base data first, what is extracted from it links back to it).
 * The list read gives each thread's message metadata (what the intake rules
 * and the correspondents read); the full-content read (`gmail_get_thread`,
 * format=full, MIME to text, HTML to markdown) gives the bodies, only for the
 * threads let in, only on a run that writes them.
 */
export const GOOGLE_THREAD_MAPPING: SyncKindMappingInput = {
  version: 1,
  shape: "channel",
  form: "thread",
  read: {
    verb: "gmail_list_threads",
    collection: "threads",
    pageMax: 100,
    // Gmail's documented search operators: the first import reads the window,
    // a steady run only threads with mail after the last completed run.
    params: {
      query: "newer_than:{windowDays}d",
      maxResults: "{pageSize}",
      pageToken: "{pageToken}",
    },
    steadyParams: { query: "after:{sinceEpochSeconds}" },
    // The verb's default body budget per thread (its max is 200000).
    detail: {
      verb: "gmail_get_thread",
      params: { id: "{id}", maxChars: 50000 },
      into: "detail",
    },
  },
  record: {
    id: "id",
    source: "gmail",
    // `error`: the list verb's per-thread detail failed; `detail.error`: the
    // full-content read of this one thread failed.
    skipWhen: [{ path: "error" }, { path: "detail.error" }],
    messages: "messages",
    message: {
      id: "id",
      time: "internalDate",
      fromSelf: { path: "labelIds", contains: "SENT" },
      from: "headers[name=From].value",
      addresses: [
        "headers[name=From].value",
        "headers[name=To].value",
        "headers[name=Cc].value",
      ],
      subject: "headers[name=Subject].value",
    },
    bodies: { list: "detail.messages", id: "id", text: "body" },
  },
  changeToken: null,
};
