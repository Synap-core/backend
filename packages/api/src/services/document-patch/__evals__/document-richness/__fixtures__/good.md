# Wave report: billing lane

The lane ran in [[entity:4f1c2a9e-7b3d-4e8a-9c21-5d6e7f8a9b0c|Billing lane session]]; its pull request merged on 4 December.

## What shipped

:::synap-entity{id="21c87ef5-9127-4fbf-968f-867ca0fea627"}
Invoice export, merged.
:::

[[entity:8d2e4b1a-1111-4c22-9d33-444455556666|Retry on 502]] is in review.

:::synap-cell{cellKey="chart-bar"}
```json
{"profileSlug":"task","groupBy":"status","label":"Open tasks","data":[{"label":"Last week","value":41},{"label":"This week","value":27}],"capturedAt":"2026-12-05T10:00:00Z"}
```

Open tasks fell this week.
:::

## Decisions taken

- [[entity:9a7b6c5d-2222-4e33-8f44-555566667777|Keep the CSV format for exports]]
- [[entity:0b1c2d3e-3333-4f44-9a55-666677778888|Retries stop after three attempts]]

## Decisions only you can take

:::synap-ask
```json
{"key":"ship-friday","label":"Ship on Friday?","ask":{"mode":"confirm","prompt":"Ship the export to every pod on Friday, behind a flag?","yes":{"description":"Every pod gets it behind a flag","recommended":true},"no":{"description":"Stays on the lab pod"}}}
```

Ship the export to every pod on Friday?
:::
