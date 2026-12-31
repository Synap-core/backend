# Pod-admin theme files

ONE css file re-skins the console. A pod admin loads it in **Settings › Appearance** (choose a file, paste it, or start from
an example; Check shows what is wrong; Apply keeps it on the pod, so it covers every page, the sign-in page included; "Back to
the default look" removes it). The pod stores the text (`consoleTheme`); every page read re-validates it. An operator can also
point `POD_ADMIN_THEME_FILE` at a path on the host, which wins over the pod's file (re-read on mtime change, no restart).
With no theme the console wears the **Modern** look: Synap's default tokens (`app/synap-tokens.css`) and the console's
own look tokens, which default to them (`app/globals.css`: the pastel field, the glass chrome, the 1.75 corner dial, the
system fonts). `classic.theme.css` is the look before it (ochre, the logo-yellow AI, small corners, the plain top wash, no
chrome fill, the dial at 1, the old durations), a COMPLETE file: it sets every value that differs from Modern, so a later
change to the defaults never leaks into it. Fonts cannot come back: a theme cannot load a font file and the console ships
none, so Classic uses the system fonts too. `starter.theme.css` is a commented file to start your own from. Menteo, the
example Modern grew from, is no longer shipped (a pod that stored it keeps it; it is a test fixture,
`lib/__fixtures__/menteo-v2.theme.css`).

## Format

```css
:root {
  /* both modes: look tokens */
}
.light {
  /* light-mode tokens */
}
.dark {
  /* dark-mode tokens  */
}
```

Only custom properties, only these two families:

| Family                                                       | What                                                                                                   | Notes                                                                                                                                                         |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--synap-*`                                                  | colour, elevation, borders, focus (`app/synap-tokens.css` is the list; any other name is refused)      | colours the console derives its palette from must be `#rrggbb` or `rgb()/rgba()`; the rest may be any css value                                               |
| `--pa-radius-scale`                                          | ONE dial for every other corner: the console's 580 fixed `rounded-sm…3xl` corners are multiplied by it | a number 0.5 to 3 (1 = the fixed corners as written); `:root` only; default 1.75                                                                              |
| `--pa-bloom`                                                 | the page's background field (any css gradient), per mode                                               | gradients only: no `url()`; default: four pastel washes (`--synap-warning/info/success/ai-light`)                                                             |
| `--pa-chrome-fill`                                           | the translucent fill of the top bar and the side nav, blurred by `--pa-glass-blur`                     | a colour; per mode; default: `--synap-paper` at 55 %                                                                                                          |
| `--pa-radius-small/medium/large`                             | the 3 concentric radii (`rounded-small/medium/large`)                                                  | a length; `:root` only; default: `--synap-radius-control/container/floating`                                                                                  |
| `--pa-font-sans/heading/mono`                                | font stacks                                                                                            | family names only, no functions; `:root` only; default: `--synap-font-body/heading/mono`, system stacks. A theme cannot load a font file                      |
| `--pa-ease`, `--pa-dur-fast`                                 | the default `transition-*` easing and duration                                                         | default: `--synap-ease-standard`, `--synap-duration-fast`                                                                                                     |
| `--pa-ease-spring`, `--pa-dur-base/slow`, `--pa-press-scale` | declared for components to adopt                                                                       | nothing reads them yet; default: `--synap-ease-spring`, `--synap-duration-slow` (260 ms), `--synap-duration-draw` (420 ms), `--synap-press-scale`             |
| `--pa-glass-blur/saturate`                                   | the backdrop of `.pa-glass` surfaces and the chrome                                                    | default: `--synap-glass-blur/saturate`. Blur + saturate only: a surface keeps its own fill and ring. The receiver card (sign-in, connect, consent) carries it |

## What a renderer frame receives

Frames (the session room, every card in it) get the theme's `--synap-*` values only. The compiler writes the matching
ones for the look tokens (`PA_FRAME_TOKENS` in `lib/theme-file.ts`): radii, `--pa-radius-scale`, fonts, easing, spring,
durations, press scale and glass. It also points the spatial surfaces at `--synap-paper` / `-background*` when a theme sets those and not the
surface. The corner dial's own value, the bloom and the chrome fill stay in the console.

## Versions: telling an admin their theme is older

A bundled example starts with a marker, its FIRST comment: `/* @theme <id> @version <n> */` (id: lower-case letters, digits,
dashes; n: a positive integer). `lib/theme-marker.ts` reads it from the raw text; the compiler strips comments, so a marker
is never needed to compile. When the theme in Settings › Appearance carries a marker for a bundled id with a lower version,
the page offers "Update to the latest <name>", which only LOADS the example into the editor (the admin still presses Check and
Apply). No marker or an unknown id: nothing is said. A Menteo stored before markers (first comment starts "Menteo, as a pod-admin
theme file") counts as `menteo` version 1.

**Rule:** when you change an example in a way an admin should pick up, bump its `@version`. `lib/theme-marker.test.ts` keeps a
hash of each example's text (marker line excluded) next to its version and fails when the text changed and the numbers did not:
bump the version in the file, then update both numbers in `SHIPPED`.

## What is refused (whole file, with the reasons in the server log; the default look stays)

At-rules, selectors other than the three blocks, `url()` and image functions, `;`/`{}`/`\`/`!` inside a value,
a `var()` of anything but `--synap-*`/`--pa-*`, files over 32 KiB, and any palette whose derived pairs fall under WCAG
(4.5:1 ink on every surface and text on every fill, 3:1 focus ring). Same floors as `__tripwires__/ochre-tokens.test.ts`.

## How it works

`lib/theme-file.ts` parses the file, merges it over the token mirror, derives the HeroUI palette with the SAME
`heroUIColors` the build uses, and emits `:root:root / :root.light / :root.dark` rules (`--heroui-*` triplets, radii,
fonts, your tokens). `app/layout.tsx` injects that one `<style>`. The file's own text is never served.

## Keeping the console themeable

A theme only reaches what is tokenised, so `__tripwires__/theme-bypass-ratchet.test.ts` counts, per file, the literals
that ignore it: arbitrary radius (`rounded-[..]`, `border-radius: 8px`), colour (`#hex`, `rgb()`, `hsl()`), motion
(`cubic-bezier(`, `duration-[`, a raw `200ms` in `transition:`) and `shadow-[`. A file's count may never rise and a new
file starts at 0. The fixed `rounded-sm…3xl` and `rounded-small|medium|large` are themed and not counted.

- It fails: swap the literal for a token (`bg-primary`, `rounded-md`, `var(--pa-ease)`, `var(--synap-*)`).
- You removed some: lock it in with `UPDATE_RATCHET=1 node_modules/.bin/vitest run __tripwires__/theme-bypass-ratchet.test.ts`
  (it only lowers `__tripwires__/theme-bypass-baseline.json`, never raises). Please do.
- Never raise the baseline to make a test pass; add the missing token instead.

## Removing a token

The pod keeps an admin's theme text exactly as saved, so a token you remove would otherwise make every theme
that used it fail to compile and drop the console to its default look. When you remove a look token, add its
name to `REMOVED_PA_TOKENS` in `lib/theme-file.ts`: it is then accepted and ignored. Never just delete it.
