# Wave report: billing lane

Lane session 4f1c2a9e-7b3d-4e8a-9c21-5d6e7f8a9b0c, PR #1412 merged at 3b656ae7.

## What shipped

| Item | Status | Ref |
|---|---|---|
| Invoice export | merged | 21c87ef5 |
| Retry on 502 | in review | `8d2e4b1a` |

Open tasks went from 41 to 27 this week (counted with synap_get_entities).

## Decisions taken

- Keep the CSV format for exports (decision 9a7b6c5d)
- Retries stop after three attempts

## Decisions only you can take

| Question | Default |
|---|---|
| Ship the export to every pod on Friday | Yes, behind a flag |
| Charge for the export | No |

## Open questions

- Should the retry wait double each time?
