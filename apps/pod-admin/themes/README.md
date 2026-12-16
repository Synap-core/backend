# Pod-admin theme files

ONE css file re-skins the console. Point `POD_ADMIN_THEME_FILE` at it (a path on the pod's volume); unset keeps the
default look. Edit the file and the next request shows it (re-read on mtime change, no restart).
`menteo.theme.css` is the worked example (Menteo's paper-and-ink, rounded type, big radii, iOS easing, glass).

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

| Family                                                       | What                                                                                              | Notes                                                                                                                                                                        |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--synap-*`                                                  | colour, elevation, borders, focus (`app/synap-tokens.css` is the list; any other name is refused) | colours the console derives its palette from must be `#rrggbb` or `rgb()/rgba()`; the rest may be any css value                                                              |
| `--pa-radius-small/medium/large`                             | the 3 concentric radii (`rounded-small/medium/large`)                                             | a length; `:root` only                                                                                                                                                       |
| `--pa-font-sans/heading/mono`                                | font stacks                                                                                       | family names only, no functions; `:root` only. The face must be installed on the reader's device (a theme cannot load a font file)                                           |
| `--pa-ease`, `--pa-dur-fast`                                 | the default `transition-*` easing and duration                                                    |                                                                                                                                                                              |
| `--pa-ease-spring`, `--pa-dur-base/slow`, `--pa-press-scale` | declared for components to adopt                                                                  | nothing reads them yet                                                                                                                                                       |
| `--pa-glass-blur/saturate`                                   | the backdrop of `.pa-glass` surfaces                                                              | blur + saturate only: a surface keeps its own translucent fill and ring. Today the receiver card (sign-in, connect, consent) carries it; add the class to adopt it elsewhere |

## What is refused (whole file, with the reasons in the server log; the default look stays)

At-rules, selectors other than the three blocks, `url()` and image functions, `;`/`{}`/`\`/`!` inside a value,
a `var()` of anything but `--synap-*`/`--pa-*`, files over 32 KiB, and any palette whose derived pairs fall under WCAG
(4.5:1 ink on every surface and text on every fill, 3:1 focus ring). Same floors as `__tripwires__/ochre-tokens.test.ts`.

## How it works

`lib/theme-file.ts` parses the file, merges it over the token mirror, derives the HeroUI palette with the SAME
`heroUIColors` the build uses, and emits `:root:root / :root.light / :root.dark` rules (`--heroui-*` triplets, radii,
fonts, your tokens). `app/layout.tsx` injects that one `<style>`. The file's own text is never served.
