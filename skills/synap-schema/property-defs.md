## Creating properties

```json
POST /api/hub/property-defs
{
  "userId":      "{userId}",
  "workspaceId": "{workspaceId}",
  "profileId":   "{profileId}",    // the profile this property belongs to
  "slug":        "durationMinutes",
  "valueType":   "number",
  "constraints": { "min": 0, "max": 600 },
  "uiHints":     { "format": "compact", "displayName": "Duration" }
}
```

Value types: `string`, `number`, `boolean`, `date`, `entity_id`, `array`, `object`, `secret`. Full reference in **`property-types.md`**.

For linking properties, always use `entity_id` with `targetProfileSlug` in constraints:

```json
{
  "slug": "hostId",
  "valueType": "entity_id",
  "constraints": { "targetProfileSlug": "person" },
  "uiHints": { "displayName": "Host" }
}
```

This stores the id and enables the link UX, but it creates NO edge by itself: the edge exists only when the property is mapped to a relation def. In a space `definition` or a template, declare it with `relation: <relation-def slug>` beside `targetProfileSlug` (`system/synap/workspace-design`, "declares the relation it creates"). On a field added with `synap_define_kind`, create the edge with `synap_link_entities`.

### When a kind's records happen (temporal role)

A `date` field counts in the time window (`synap_get_entities` with `window`) only once the kind says it is when its records happen: its **temporal role**. `at` = one moment (a call, a publish date), `start` / `end` = a span, `due` = a deadline. A history date (when a decision was made, when something was recorded) gets none.

- **Declare it** on an EXISTING date field: re-call `synap_define_kind` with the kind's slug and just that field (`slug`, `valueType: "date"`, `temporalRole`), or `PATCH /api/hub/property-defs/:id` with `temporalRole: { profileId, role }`. `null` clears it. Governed: an agent gets a proposal. A NEW field gets its role once it exists (the reply says `deferred`).
- **One field per role per kind**; a child kind never adds a second one through inheritance. Refused for a field the kind does not link or a field that is not a `date`.
- On approval every record of the kind is re-indexed at once, so the window sees them as soon as the call returns.
- An all-day date (no time) is read in the reader's own time zone.
