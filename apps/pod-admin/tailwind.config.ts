import type { Config } from "tailwindcss";
import plugin from "tailwindcss/plugin";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { heroUIColors, readTokens } from "./lib/ochre-theme";
import { typeScaleUtilities } from "./lib/type-scale";
// HeroUI v2 plugin — wires CSS variables + tailwind-variants strings.
// We import via require() so Next.js's TS loader handles it cleanly.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { heroui } = require("@heroui/react");

/**
 * Pod Admin theme — denser, calmer sibling of the Synap apps.
 *
 * Corners are the token SSOT's: HeroUI's three radii are
 * `--synap-radius-container`, the radius a renderer frame draws a card with,
 * so a theme moves the console and its frames together.
 *
 * COLOURS come from the ochre token SSOT (decision 53e110df): the mirrored
 * `app/synap-tokens.css` is read here and turned into HeroUI's palette by
 * `lib/ochre-theme.ts`, so no colour is written in this file. The status
 * palette is the only place red/amber/green appear: green=healthy,
 * amber=stale/expiring, red=down/expired, grey=unknown. Never decorative.
 */
const tokensCss = readFileSync(join(__dirname, "app/synap-tokens.css"), "utf8");

/** A HeroUI colour as a Tailwind colour that keeps opacity modifiers. */
const heroColor = (name: string) =>
  `hsl(var(--heroui-${name}) / <alpha-value>)`;

const config: Config = {
  content: [
    "./app/**/*.{js,ts,jsx,tsx,mdx}",
    "./components/**/*.{js,ts,jsx,tsx,mdx}",
    "./node_modules/@heroui/theme/dist/**/*.{js,ts,jsx,tsx,mjs}",
  ],
  darkMode: "class",
  theme: {
    extend: {
      fontFamily: {
        sans: [
          "var(--font-sans)",
          "Geist",
          "ui-sans-serif",
          "system-ui",
          "sans-serif",
        ],
        heading: ["var(--font-heading)", "Fraunces", "Georgia", "serif"],
        mono: [
          "var(--font-mono)",
          "JetBrains Mono",
          "ui-monospace",
          "monospace",
        ],
      },
      // Motion is part of a theme file's look (--pa-ease, --pa-dur-fast): every
      // bare `transition-*` follows it; the fallbacks are Tailwind's own defaults.
      transitionTimingFunction: {
        DEFAULT: "var(--pa-ease, cubic-bezier(0.4, 0, 0.2, 1))",
      },
      transitionDuration: { DEFAULT: "var(--pa-dur-fast, 150ms)" },
      // ONE dial (--pa-radius-scale, a theme file's) for every corner that is not a
      // HeroUI radius: the values are Tailwind's own, times the scale (default 1).
      borderRadius: Object.fromEntries(
        Object.entries({
          sm: 0.125,
          DEFAULT: 0.25,
          md: 0.375,
          lg: 0.5,
          xl: 0.75,
          "2xl": 1,
          "3xl": 1.5,
        })
          .map(([key, rem]) => [
            key,
            `calc(${rem}rem * var(--pa-radius-scale, 1))`,
          ])
          .concat([
            // A space's arch (`identity-mark.tsx`): a shape, not a corner. Parts
            // of its own box, so a half circle on top at every size; the dial
            // above would bend it.
            ["arch", "50% 50% 22.222% 22.222% / 40% 40% 17.778% 17.778%"],
          ])
      ),
      letterSpacing: {
        tightest: "-0.025em",
      },
      colors: {
        // Status — the only place red/amber/green appear as decoration.
        // Theme-varying: each is the HeroUI semantic colour of the mode.
        status: {
          healthy: heroColor("success"),
          stale: heroColor("warning"),
          down: heroColor("danger"),
          unknown: heroColor("default-500"),
        },
      },
    },
  },
  plugins: [
    // The sidebar's remembered collapse, set on <html> before paint
    // (`lib/nav-collapsed.ts`), so its widths are CSS rather than state.
    plugin(({ addVariant }) =>
      addVariant("nav-collapsed", "html[data-nav-collapsed] &")
    ),
    // @heroui/theme 2.4.x writes Tailwind v4 class names; this app builds with
    // Tailwind v3, which has no `outline-solid`. Its fields carry
    // `!outline-solid outline-transparent`, so without the rule the browser's
    // own `outline: auto` focus ring (blue) drew around every input.
    plugin(({ addUtilities }) =>
      addUtilities({ ".outline-solid": { "outline-style": "solid" } })
    ),
    heroui({
      defaultTheme: "dark",
      defaultExtendTheme: "dark",
      layout: {
        radius: {
          // Controls share `medium` with in-flow boxes, so the token scale's
          // pill cannot ride it: all three are the container radius.
          small: "var(--synap-radius-container)",
          medium: "var(--synap-radius-container)",
          large: "var(--synap-radius-container)",
        },
        borderWidth: {
          small: "1px",
          medium: "1px",
          large: "1px",
        },
      },
      themes: {
        light: { colors: heroUIColors(readTokens(tokensCss, "light")) },
        dark: { colors: heroUIColors(readTokens(tokensCss, "dark")) },
      },
    }),
    // Named text sizes (`type-meta`, `type-caption`, …: `lib/type-scale.ts`).
    // Registered AFTER heroui so a named size wins over a component's own.
    plugin(({ addUtilities }) => addUtilities(typeScaleUtilities)),
  ],
};

export default config;
