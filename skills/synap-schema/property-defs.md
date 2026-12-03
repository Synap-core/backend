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
