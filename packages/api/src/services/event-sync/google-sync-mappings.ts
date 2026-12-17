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

export const GOOGLE_THREAD_MAPPING: SyncKindMappingInput = {
  version: 1,
  shape: "person",
  form: "correspondents",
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
  },
  record: {
    id: "id",
    // Set by the verb's expand when the per-thread detail call failed.
    skipWhen: [{ path: "error" }],
    messages: "messages",
    message: {
      time: "internalDate",
      fromSelf: { path: "labelIds", contains: "SENT" },
      from: "headers[name=From].value",
      addresses: [
        "headers[name=From].value",
        "headers[name=To].value",
        "headers[name=Cc].value",
      ],
    },
  },
  changeToken: null,
};
