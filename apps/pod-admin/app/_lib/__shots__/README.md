# Screenshot harness for pod admin

Draws the real body of a pod admin page with fixtures, then turns it into a
PNG. It boots no pod, no sign-in and no server: a jsdom test mocks `lib/trpc`
(`mock-trpc.tsx`) and `next/navigation`, renders the page with
`shot-harness.ts`, and `scripts/shots.sh` runs tailwind and
chrome-headless-shell over the HTML it wrote.

## Add a screen

Copy `app/(admin)/display/views/_lib/views-page.shot.dom.test.tsx` next to the
page. Name each state `{screen, state, width}`, give it the reads the page makes
(`reads().ok("<router>.<procedure>", data)`, `.failed(...)`, `.loading(...)`) and
the words the state must show. A procedure the page reads with no fixture turns
the test red and names it.

## Run it

1. `SHOTS_OUT=<dir> pnpm vitest run <the *.shot.dom.test.tsx files>` (in
   `apps/pod-admin`; or `be-app-file` with `SHOTS_OUT` in the environment).
2. `apps/pod-admin/scripts/shots.sh <dir>` writes `<screen>--<state>--<width>.png`
   beside the HTML (`THEME=dark` for the dark theme). A frame
   in the shot gets the theme's real `--synap-*` values, as its host gives them.

Without `SHOTS_OUT` the tests still render and assert and write nothing, so the
normal test run keeps every shot honest.

## What the shots are

Fixtures are typed against `@synap-core/api-types` (a path that is not a
procedure, or a field the output no longer has, is a typecheck error). The shots
show fixture names only, never pod data.
