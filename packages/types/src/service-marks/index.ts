/**
 * Service marks — the ONE registry for third-party service identity.
 *
 * `{ id → name, mark (SVG path), brand colour }` for the services Synap
 * connects to or imports from (Telegram, WhatsApp, Gmail, GitHub, …). Every
 * surface that shows WHICH service something came from resolves it here — a
 * chat header chip, a connector card, an integrations list — so a user
 * recognises a service by its real mark instead of recalling which generic
 * glyph a given screen chose for it. Never hand-write a service → icon/colour
 * /label map at a call site; add a row here.
 *
 * CONTENT, NOT CHROME. A brand mark and its colour belong to the brand owner,
 * like a tldraw shape colour belongs to the canvas content: they are EXEMPT
 * from the tokens-only rule (`.claude/rules/ui-rules.md` "Third-party service
 * marks"). Everything AROUND a mark — the chip, the row, the label — tokenizes
 * as normal.
 *
 * SOURCE + LICENCE. Paths and colours are vendored (only the marks we use,
 * a few KB) from Simple Icons v16.32.0 (https://simpleicons.org), which is
 * released under CC0-1.0. Simple Icons' disclaimer applies: CC0 covers the
 * project, not the trademarks — each mark is used only to refer to that
 * service, per its owner's guidelines. Brands whose owners asked Simple Icons
 * to REMOVE their mark (Slack, LinkedIn, Microsoft Outlook, OpenAI — absent
 * from v16.32.0) carry `path: null`: we do not vendor a withdrawn mark from an
 * older release. They render the neutral glyph tinted with the brand colour
 * until an owner-supplied asset is licensed.
 *
 * Pure + dependency-free (only the vocabulary door for the unknown-id name) —
 * safe in browser, Electron, React Native, Node and CLI. Renderers:
 * `ServiceMark` in `@synap-core/object-registry/react` (web) and relay's
 * `src/components/ServiceMark.tsx` (native); both draw exactly what
 * {@link resolveServiceMark} returns and decide nothing themselves.
 */

import { humanizeToken } from "../vocabulary/index.js";

export interface ServiceMarkDef {
  /** Human name, exactly as the brand writes it. */
  readonly name: string;
  /**
   * The mark: ONE SVG path on a 24×24 viewBox, drawn as a fill. `null` = no
   * mark we may vendor (owner-withdrawn brand, or not a brand at all) — the
   * neutral {@link GENERIC_SERVICE_PATH} is drawn instead.
   */
  readonly path: string | null;
  /** Official brand colour (`#RRGGBB`). Omitted only with `inkMark`. */
  readonly hex?: `#${string}`;
  /**
   * The brand's own colour is black/white (GitHub, Notion, X) — its guidelines
   * render the mark in the surrounding ink, so the full-colour variant uses
   * `currentColor` too (a #000 mark would vanish on a dark ground).
   */
  readonly inkMark?: true;
  /**
   * The family this mark belongs to, a registry id: Gmail, Calendar and Drive
   * are one Google a person signs in to. Declared here, once; a list that
   * shows one row per service groups by `resolveServiceFamily`, and each
   * connection keeps its own exact mark. Omitted = its own family.
   */
  readonly family?: string;
  /** Other ids the same service arrives under (connector keys, legacy names). */
  readonly aliases?: readonly string[];
  /**
   * The service's own web app — where "Open" lands a person in the in-app
   * browser. Omitted when the service has no single web home (email, sms) or
   * is self-hosted (openwebui): a guessed URL is worse than no Open button.
   */
  readonly webUrl?: `https://${string}`;
}

/** Rendering variant: brand colour for identity surfaces, ink for dense chrome. */
export type ServiceMarkVariant = "color" | "mono";

export const SERVICE_MARKS = {
  telegram: {
    webUrl: "https://web.telegram.org",
    name: "Telegram",
    hex: "#26A5E4",
    path: "M11.944 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0a12 12 0 0 0-.056 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z",
  },
  whatsapp: {
    webUrl: "https://web.whatsapp.com",
    name: "WhatsApp",
    hex: "#25D366",
    path: "M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413Z",
  },
  discord: {
    webUrl: "https://discord.com/app",
    name: "Discord",
    hex: "#5865F2",
    path: "M20.317 4.3698a19.7913 19.7913 0 00-4.8851-1.5152.0741.0741 0 00-.0785.0371c-.211.3753-.4447.8648-.6083 1.2495-1.8447-.2762-3.68-.2762-5.4868 0-.1636-.3933-.4058-.8742-.6177-1.2495a.077.077 0 00-.0785-.037 19.7363 19.7363 0 00-4.8852 1.515.0699.0699 0 00-.0321.0277C.5334 9.0458-.319 13.5799.0992 18.0578a.0824.0824 0 00.0312.0561c2.0528 1.5076 4.0413 2.4228 5.9929 3.0294a.0777.0777 0 00.0842-.0276c.4616-.6304.8731-1.2952 1.226-1.9942a.076.076 0 00-.0416-.1057c-.6528-.2476-1.2743-.5495-1.8722-.8923a.077.077 0 01-.0076-.1277c.1258-.0943.2517-.1923.3718-.2914a.0743.0743 0 01.0776-.0105c3.9278 1.7933 8.18 1.7933 12.0614 0a.0739.0739 0 01.0785.0095c.1202.099.246.1981.3728.2924a.077.077 0 01-.0066.1276 12.2986 12.2986 0 01-1.873.8914.0766.0766 0 00-.0407.1067c.3604.698.7719 1.3628 1.225 1.9932a.076.076 0 00.0842.0286c1.961-.6067 3.9495-1.5219 6.0023-3.0294a.077.077 0 00.0313-.0552c.5004-5.177-.8382-9.6739-3.5485-13.6604a.061.061 0 00-.0312-.0286zM8.02 15.3312c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9555-2.4189 2.157-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.9555 2.4189-2.1569 2.4189zm7.9748 0c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9554-2.4189 2.1569-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.946 2.4189-2.1568 2.4189Z",
  },
  gmail: {
    webUrl: "https://mail.google.com",
    name: "Gmail",
    family: "google",
    hex: "#EA4335",
    aliases: ["google-mail", "googlemail"],
    path: "M24 5.457v13.909c0 .904-.732 1.636-1.636 1.636h-3.819V11.73L12 16.64l-6.545-4.91v9.273H1.636A1.636 1.636 0 0 1 0 19.366V5.457c0-2.023 2.309-3.178 3.927-1.964L5.455 4.64 12 9.548l6.545-4.91 1.528-1.145C21.69 2.28 24 3.434 24 5.457z",
  },
  google: {
    webUrl: "https://myaccount.google.com",
    name: "Google",
    family: "google",
    hex: "#4285F4",
    path: "M12.48 10.92v3.28h7.84c-.24 1.84-.853 3.187-1.787 4.133-1.147 1.147-2.933 2.4-6.053 2.4-4.827 0-8.6-3.893-8.6-8.72s3.773-8.72 8.6-8.72c2.6 0 4.507 1.027 5.907 2.347l2.307-2.307C18.747 1.44 16.133 0 12.48 0 5.867 0 .307 5.387.307 12s5.56 12 12.173 12c3.573 0 6.267-1.173 8.373-3.36 2.16-2.16 2.84-5.213 2.84-7.667 0-.76-.053-1.467-.173-2.053H12.48z",
  },
  "google-calendar": {
    webUrl: "https://calendar.google.com",
    name: "Google Calendar",
    family: "google",
    hex: "#4285F4",
    aliases: ["googlecalendar", "gcal"],
    path: "M18.316 5.684H24v12.632h-5.684V5.684zM5.684 24h12.632v-5.684H5.684V24zM18.316 5.684V0H1.895A1.894 1.894 0 0 0 0 1.895v16.421h5.684V5.684h12.632zm-7.207 6.25v-.065c.272-.144.5-.349.687-.617s.279-.595.279-.982c0-.379-.099-.72-.3-1.025a2.05 2.05 0 0 0-.832-.714 2.703 2.703 0 0 0-1.197-.257c-.6 0-1.094.156-1.481.467-.386.311-.65.671-.793 1.078l1.085.452c.086-.249.224-.461.413-.633.189-.172.445-.257.767-.257.33 0 .602.088.816.264a.86.86 0 0 1 .322.703c0 .33-.12.589-.36.778-.24.19-.535.284-.886.284h-.567v1.085h.633c.407 0 .748.109 1.02.327.272.218.407.499.407.843 0 .336-.129.614-.387.832s-.565.327-.924.327c-.351 0-.651-.103-.897-.311-.248-.208-.422-.502-.521-.881l-1.096.452c.178.616.505 1.082.977 1.401.472.319.984.478 1.538.477a2.84 2.84 0 0 0 1.293-.291c.382-.193.684-.458.902-.794.218-.336.327-.72.327-1.149 0-.429-.115-.797-.344-1.105a2.067 2.067 0 0 0-.881-.689zm2.093-1.931l.602.913L15 10.045v5.744h1.187V8.446h-.827l-2.158 1.557zM22.105 0h-3.289v5.184H24V1.895A1.894 1.894 0 0 0 22.105 0zm-3.289 23.5l4.684-4.684h-4.684V23.5zM0 22.105C0 23.152.848 24 1.895 24h3.289v-5.184H0v3.289z",
  },
  "google-contacts": {
    webUrl: "https://contacts.google.com",
    name: "Google Contacts",
    family: "google",
    hex: "#4285F4",
    aliases: ["googlecontacts"],
    path: "M12.48 10.92v3.28h7.84c-.24 1.84-.853 3.187-1.787 4.133-1.147 1.147-2.933 2.4-6.053 2.4-4.827 0-8.6-3.893-8.6-8.72s3.773-8.72 8.6-8.72c2.6 0 4.507 1.027 5.907 2.347l2.307-2.307C18.747 1.44 16.133 0 12.48 0 5.867 0 .307 5.387.307 12s5.56 12 12.173 12c3.573 0 6.267-1.173 8.373-3.36 2.16-2.16 2.84-5.213 2.84-7.667 0-.76-.053-1.467-.173-2.053H12.48z",
  },
  "google-drive": {
    webUrl: "https://drive.google.com",
    name: "Google Drive",
    family: "google",
    hex: "#4285F4",
    aliases: ["googledrive", "gdrive"],
    path: "M12.01 1.485c-2.082 0-3.754.02-3.743.047.01.02 1.708 3.001 3.774 6.62l3.76 6.574h3.76c2.081 0 3.753-.02 3.742-.047-.005-.02-1.708-3.001-3.775-6.62l-3.76-6.574zm-4.76 1.73a789.828 789.861 0 0 0-3.63 6.319L0 15.868l1.89 3.298 1.885 3.297 3.62-6.335 3.618-6.33-1.88-3.287C8.1 4.704 7.255 3.22 7.25 3.214zm2.259 12.653-.203.348c-.114.198-.96 1.672-1.88 3.287a423.93 423.948 0 0 1-1.698 2.97c-.01.026 3.24.042 7.222.042h7.244l1.796-3.157c.992-1.734 1.85-3.23 1.906-3.323l.104-.167h-7.249z",
  },
  github: {
    webUrl: "https://github.com",
    name: "GitHub",
    hex: "#181717",
    inkMark: true,
    path: "M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12",
  },
  notion: {
    webUrl: "https://www.notion.so",
    name: "Notion",
    hex: "#000000",
    inkMark: true,
    path: "M4.459 4.208c.746.606 1.026.56 2.428.466l13.215-.793c.28 0 .047-.28-.046-.326L17.86 1.968c-.42-.326-.981-.7-2.055-.607L3.01 2.295c-.466.046-.56.28-.374.466zm.793 3.08v13.904c0 .747.373 1.027 1.214.98l14.523-.84c.841-.046.935-.56.935-1.167V6.354c0-.606-.233-.933-.748-.887l-15.177.887c-.56.047-.747.327-.747.933zm14.337.745c.093.42 0 .84-.42.888l-.7.14v10.264c-.608.327-1.168.514-1.635.514-.748 0-.935-.234-1.495-.933l-4.577-7.186v6.952L12.21 19s0 .84-1.168.84l-3.222.186c-.093-.186 0-.653.327-.746l.84-.233V9.854L7.822 9.76c-.094-.42.14-1.026.793-1.073l3.456-.233 4.764 7.279v-6.44l-1.215-.139c-.093-.514.28-.887.747-.933zM1.936 1.035l13.31-.98c1.634-.14 2.055-.047 3.082.7l4.249 2.986c.7.513.934.653.934 1.213v16.378c0 1.026-.373 1.634-1.68 1.726l-15.458.934c-.98.047-1.448-.093-1.962-.747l-3.129-4.06c-.56-.747-.793-1.306-.793-1.96V2.667c0-.839.374-1.54 1.447-1.632z",
  },
  linear: {
    webUrl: "https://linear.app",
    name: "Linear",
    hex: "#5E6AD2",
    path: "M2.886 4.18A11.982 11.982 0 0 1 11.99 0C18.624 0 24 5.376 24 12.009c0 3.64-1.62 6.903-4.18 9.105L2.887 4.18ZM1.817 5.626l16.556 16.556c-.524.33-1.075.62-1.65.866L.951 7.277c.247-.575.537-1.126.866-1.65ZM.322 9.163l14.515 14.515c-.71.172-1.443.282-2.195.322L0 11.358a12 12 0 0 1 .322-2.195Zm-.17 4.862 9.823 9.824a12.02 12.02 0 0 1-9.824-9.824Z",
  },
  x: {
    webUrl: "https://x.com",
    name: "X",
    hex: "#000000",
    inkMark: true,
    aliases: ["twitter"],
    path: "M14.234 10.162 22.977 0h-2.072l-7.591 8.824L7.251 0H.258l9.168 13.343L.258 24H2.33l8.016-9.318L16.749 24h6.993zm-2.837 3.299-.929-1.329L3.076 1.56h3.182l5.965 8.532.929 1.329 7.754 11.09h-3.182z",
  },
  instagram: {
    webUrl: "https://www.instagram.com",
    name: "Instagram",
    hex: "#FF0069",
    path: "M7.0301.084c-1.2768.0602-2.1487.264-2.911.5634-.7888.3075-1.4575.72-2.1228 1.3877-.6652.6677-1.075 1.3368-1.3802 2.127-.2954.7638-.4956 1.6365-.552 2.914-.0564 1.2775-.0689 1.6882-.0626 4.947.0062 3.2586.0206 3.6671.0825 4.9473.061 1.2765.264 2.1482.5635 2.9107.308.7889.72 1.4573 1.388 2.1228.6679.6655 1.3365 1.0743 2.1285 1.38.7632.295 1.6361.4961 2.9134.552 1.2773.056 1.6884.069 4.9462.0627 3.2578-.0062 3.668-.0207 4.9478-.0814 1.28-.0607 2.147-.2652 2.9098-.5633.7889-.3086 1.4578-.72 2.1228-1.3881.665-.6682 1.0745-1.3378 1.3795-2.1284.2957-.7632.4966-1.636.552-2.9124.056-1.2809.0692-1.6898.063-4.948-.0063-3.2583-.021-3.6668-.0817-4.9465-.0607-1.2797-.264-2.1487-.5633-2.9117-.3084-.7889-.72-1.4568-1.3876-2.1228C21.2982 1.33 20.628.9208 19.8378.6165 19.074.321 18.2017.1197 16.9244.0645 15.6471.0093 15.236-.005 11.977.0014 8.718.0076 8.31.0215 7.0301.0839m.1402 21.6932c-1.17-.0509-1.8053-.2453-2.2287-.408-.5606-.216-.96-.4771-1.3819-.895-.422-.4178-.6811-.8186-.9-1.378-.1644-.4234-.3624-1.058-.4171-2.228-.0595-1.2645-.072-1.6442-.079-4.848-.007-3.2037.0053-3.583.0607-4.848.05-1.169.2456-1.805.408-2.2282.216-.5613.4762-.96.895-1.3816.4188-.4217.8184-.6814 1.3783-.9003.423-.1651 1.0575-.3614 2.227-.4171 1.2655-.06 1.6447-.072 4.848-.079 3.2033-.007 3.5835.005 4.8495.0608 1.169.0508 1.8053.2445 2.228.408.5608.216.96.4754 1.3816.895.4217.4194.6816.8176.9005 1.3787.1653.4217.3617 1.056.4169 2.2263.0602 1.2655.0739 1.645.0796 4.848.0058 3.203-.0055 3.5834-.061 4.848-.051 1.17-.245 1.8055-.408 2.2294-.216.5604-.4763.96-.8954 1.3814-.419.4215-.8181.6811-1.3783.9-.4224.1649-1.0577.3617-2.2262.4174-1.2656.0595-1.6448.072-4.8493.079-3.2045.007-3.5825-.006-4.848-.0608M16.953 5.5864A1.44 1.44 0 1 0 18.39 4.144a1.44 1.44 0 0 0-1.437 1.4424M5.8385 12.012c.0067 3.4032 2.7706 6.1557 6.173 6.1493 3.4026-.0065 6.157-2.7701 6.1506-6.1733-.0065-3.4032-2.771-6.1565-6.174-6.1498-3.403.0067-6.156 2.771-6.1496 6.1738M8 12.0077a4 4 0 1 1 4.008 3.9921A3.9996 3.9996 0 0 1 8 12.0077",
  },
  messenger: {
    webUrl: "https://www.messenger.com",
    name: "Messenger",
    hex: "#0866FF",
    aliases: ["facebook-messenger"],
    path: "M12 0C5.24 0 0 4.952 0 11.64c0 3.499 1.434 6.521 3.769 8.61a.96.96 0 0 1 .323.683l.065 2.135a.96.96 0 0 0 1.347.85l2.381-1.053a.96.96 0 0 1 .641-.046A13 13 0 0 0 12 23.28c6.76 0 12-4.952 12-11.64S18.76 0 12 0m6.806 7.44c.522-.03.971.567.63 1.094l-4.178 6.457a.707.707 0 0 1-.977.208l-3.87-2.504a.44.44 0 0 0-.49.007l-4.363 3.01c-.637.438-1.415-.317-.995-.966l4.179-6.457a.706.706 0 0 1 .977-.21l3.87 2.505c.15.097.344.094.491-.007l4.362-3.008a.7.7 0 0 1 .364-.13",
  },
  dropbox: {
    webUrl: "https://www.dropbox.com/home",
    name: "Dropbox",
    hex: "#0061FF",
    path: "M6 1.807L0 5.629l6 3.822 6.001-3.822L6 1.807zM18 1.807l-6 3.822 6 3.822 6-3.822-6-3.822zM0 13.274l6 3.822 6.001-3.822L6 9.452l-6 3.822zM18 9.452l-6 3.822 6 3.822 6-3.822-6-3.822zM6 18.371l6.001 3.822 6-3.822-6-3.822L6 18.371z",
  },
  todoist: {
    webUrl: "https://app.todoist.com",
    name: "Todoist",
    hex: "#E44332",
    path: "M21 0H3C1.35 0 0 1.35 0 3v3.858s3.854 2.24 4.098 2.38c.31.18.694.177 1.004 0 .26-.147 8.02-4.608 8.136-4.675.279-.161.58-.107.748-.01.164.097.606.348.84.48.232.134.221.502.013.622l-9.712 5.59c-.346.2-.69.204-1.048.002C3.478 10.907.998 9.463 0 8.882v2.02l4.098 2.38c.31.18.694.177 1.004 0 .26-.147 8.02-4.609 8.136-4.676.279-.16.58-.106.748-.008.164.096.606.347.84.48.232.133.221.5.013.62-.208.121-9.288 5.346-9.712 5.59-.346.2-.69.205-1.048.002C3.478 14.951.998 13.506 0 12.926v2.02l4.098 2.38c.31.18.694.177 1.004 0 .26-.147 8.02-4.609 8.136-4.676.279-.16.58-.106.748-.009.164.097.606.348.84.48.232.133.221.502.013.622l-9.712 5.59c-.346.199-.69.204-1.048.001C3.478 18.994.998 17.55 0 16.97V21c0 1.65 1.35 3 3 3h18c1.65 0 3-1.35 3-3V3c0-1.65-1.35-3-3-3z",
  },
  spotify: {
    webUrl: "https://open.spotify.com",
    name: "Spotify",
    hex: "#1ED760",
    path: "M12 0C5.4 0 0 5.4 0 12s5.4 12 12 12 12-5.4 12-12S18.66 0 12 0zm5.521 17.34c-.24.359-.66.48-1.021.24-2.82-1.74-6.36-2.101-10.561-1.141-.418.122-.779-.179-.899-.539-.12-.421.18-.78.54-.9 4.56-1.021 8.52-.6 11.64 1.32.42.18.479.659.301 1.02zm1.44-3.3c-.301.42-.841.6-1.262.3-3.239-1.98-8.159-2.58-11.939-1.38-.479.12-1.02-.12-1.14-.6-.12-.48.12-1.021.6-1.141C9.6 9.9 15 10.561 18.72 12.84c.361.181.54.78.241 1.2zm.12-3.36C15.24 8.4 8.82 8.16 5.16 9.301c-.6.179-1.2-.181-1.38-.721-.18-.601.18-1.2.72-1.381 4.26-1.26 11.28-1.02 15.721 1.621.539.3.719 1.02.419 1.56-.299.421-1.02.599-1.559.3z",
  },
  slack: {
    webUrl: "https://app.slack.com",
    name: "Slack",
    hex: "#4A154B",
    path: null,
  },
  // Import sources (Import → Curate → Build): named on every staged item's
  // source line. Marks not vendored yet — the neutral glyph in brand colour.
  youtube: {
    webUrl: "https://www.youtube.com",
    name: "YouTube",
    hex: "#FF0000",
    path: null,
  },
  tiktok: {
    webUrl: "https://www.tiktok.com",
    name: "TikTok",
    hex: "#000000",
    inkMark: true,
    path: null,
  },
  linkedin: {
    webUrl: "https://www.linkedin.com",
    name: "LinkedIn",
    hex: "#0A66C2",
    path: null,
  },
  outlook: {
    webUrl: "https://outlook.office.com",
    name: "Outlook",
    hex: "#0078D4",
    aliases: ["microsoft-outlook", "microsoftoutlook"],
    path: null,
  },
  // Not brands — channel PROTOCOLS / self-hosted tools that surfaces list
  // beside the brands. Named here so no surface keeps a second label map;
  // drawn with the neutral glyph in the surrounding ink.
  email: {
    name: "Email",
    inkMark: true,
    // The mail servers a message leaves through: the destination is email.
    aliases: ["smtp", "imap", "stalwart"],
    path: null,
  },
  sms: {
    name: "SMS",
    inkMark: true,
    path: null,
  },
  openwebui: {
    name: "Open WebUI",
    inkMark: true,
    path: null,
  },
  // AI clients a person connects from a computer (the API's
  // `SURFACE_AGENT_TYPES`): an agent is named "<client> on <computer>"
  // (`agentDisplayName`), so the client's name must be its own, not a
  // humanized id ("Claude code"). No mark is vendored yet: each draws the
  // neutral glyph in the surrounding ink until its owner's asset is licensed.
  "claude-code": {
    name: "Claude Code",
    inkMark: true,
    path: null,
  },
  "claude-desktop": {
    name: "Claude Desktop",
    inkMark: true,
    path: null,
  },
  chatgpt: {
    name: "ChatGPT",
    inkMark: true,
    path: null,
  },
  opencode: {
    name: "OpenCode",
    inkMark: true,
    path: null,
  },
  windsurf: {
    name: "Windsurf",
    inkMark: true,
    path: null,
  },
  goose: {
    name: "Goose",
    inkMark: true,
    path: null,
  },
  zed: {
    name: "Zed",
    inkMark: true,
    path: null,
  },
  vscode: {
    name: "VS Code",
    inkMark: true,
    path: null,
  },
  grok: {
    name: "Grok",
    inkMark: true,
    path: null,
  },
  codex: {
    name: "Codex",
    inkMark: true,
    path: null,
  },
  cursor: {
    name: "Cursor",
    inkMark: true,
    path: null,
  },
  raycast: {
    name: "Raycast",
    inkMark: true,
    path: null,
  },
  proton: {
    name: "Proton",
    inkMark: true,
    path: null,
  },
  hermes: {
    name: "Hermes Agent",
    inkMark: true,
    path: null,
  },
  antigravity: {
    name: "Antigravity",
    inkMark: true,
    path: null,
  },
  // Where an action on the outside world lands (a deploy, a tool run, a
  // webhook a host posts from: the outbound flow, plan 3.7). Paths from
  // Simple Icons v16.32.0, like the rest.
  vercel: {
    webUrl: "https://vercel.com",
    name: "Vercel",
    hex: "#000000",
    inkMark: true,
    path: "m12 1.608 12 20.784H0Z",
  },
  coolify: {
    webUrl: "https://app.coolify.io",
    name: "Coolify",
    hex: "#6B16ED",
    path: "M4.364 4.364V0h17.454v4.364zm0 13.09H0V4.365h4.364zm0 0h17.454v4.364H4.364ZM6.545 6.546v-1.7H22.3V2.182H24v4.363zm0 0v10.4h-1.7v-10.4ZM3.882 17.936v1.7h-1.7v-1.7ZM24 24H6.545v-1.7H22.3v-2.664H24Z",
  },
  hetzner: {
    webUrl: "https://console.hetzner.cloud",
    name: "Hetzner",
    hex: "#D50C2D",
    aliases: ["hcloud"],
    path: "M0 0v24h24V0H0zm4.602 4.025h2.244c.509 0 .716.215.716.717v5.64h8.883v-5.64c0-.509.215-.717.717-.717h2.229c.5 0 .71.23.724.717v14.516c0 .509-.215.717-.717.717h-2.23c-.51 0-.717-.215-.717-.717v-5.735H7.562v5.735c0 .516-.215.717-.716.717H4.602c-.51 0-.717-.208-.717-.717V4.742c0-.509.207-.717.717-.717z",
  },
  stripe: {
    webUrl: "https://dashboard.stripe.com",
    name: "Stripe",
    hex: "#635BFF",
    path: "M13.976 9.15c-2.172-.806-3.356-1.426-3.356-2.409 0-.831.683-1.305 1.901-1.305 2.227 0 4.515.858 6.09 1.631l.89-5.494C18.252.975 15.697 0 12.165 0 9.667 0 7.589.654 6.104 1.872 4.56 3.147 3.757 4.992 3.757 7.218c0 4.039 2.467 5.76 6.476 7.219 2.585.92 3.445 1.574 3.445 2.583 0 .98-.84 1.545-2.354 1.545-1.875 0-4.965-.921-6.99-2.109l-.9 5.555C5.175 22.99 8.385 24 11.714 24c2.641 0 4.843-.624 6.328-1.813 1.664-1.305 2.525-3.236 2.525-5.732 0-4.128-2.524-5.851-6.594-7.305h.003z",
  },
  n8n: {
    name: "n8n",
    hex: "#EA4B71",
    path: "M21.4737 5.6842c-1.1772 0-2.1663.8051-2.4468 1.8947h-2.8955c-1.235 0-2.289.893-2.492 2.111l-.1038.623a1.263 1.263 0 0 1-1.246 1.0555H11.289c-.2805-1.0896-1.2696-1.8947-2.4468-1.8947s-2.1663.8051-2.4467 1.8947H4.973c-.2805-1.0896-1.2696-1.8947-2.4468-1.8947C1.1311 9.4737 0 10.6047 0 12s1.131 2.5263 2.5263 2.5263c1.1772 0 2.1663-.8051 2.4468-1.8947h1.4223c.2804 1.0896 1.2696 1.8947 2.4467 1.8947 1.1772 0 2.1663-.8051 2.4468-1.8947h1.0008a1.263 1.263 0 0 1 1.2459 1.0555l.1038.623c.203 1.218 1.257 2.111 2.492 2.111h.3692c.2804 1.0895 1.2696 1.8947 2.4468 1.8947 1.3952 0 2.5263-1.131 2.5263-2.5263s-1.131-2.5263-2.5263-2.5263c-1.1772 0-2.1664.805-2.4468 1.8947h-.3692a1.263 1.263 0 0 1-1.246-1.0555l-.1037-.623A2.52 2.52 0 0 0 13.9607 12a2.52 2.52 0 0 0 .821-1.4794l.1038-.623a1.263 1.263 0 0 1 1.2459-1.0555h2.8955c.2805 1.0896 1.2696 1.8947 2.4468 1.8947 1.3952 0 2.5263-1.131 2.5263-2.5263s-1.131-2.5263-2.5263-2.5263m0 1.2632a1.263 1.263 0 0 1 1.2631 1.2631 1.263 1.263 0 0 1-1.2631 1.2632 1.263 1.263 0 0 1-1.2632-1.2632 1.263 1.263 0 0 1 1.2632-1.2631M2.5263 10.7368A1.263 1.263 0 0 1 3.7895 12a1.263 1.263 0 0 1-1.2632 1.2632A1.263 1.263 0 0 1 1.2632 12a1.263 1.263 0 0 1 1.2631-1.2632m6.3158 0A1.263 1.263 0 0 1 10.1053 12a1.263 1.263 0 0 1-1.2632 1.2632A1.263 1.263 0 0 1 7.579 12a1.263 1.263 0 0 1 1.2632-1.2632m10.1053 3.7895a1.263 1.263 0 0 1 1.2631 1.2632 1.263 1.263 0 0 1-1.2631 1.2631 1.263 1.263 0 0 1-1.2632-1.2631 1.263 1.263 0 0 1 1.2632-1.2632",
  },
  resend: {
    webUrl: "https://resend.com",
    name: "Resend",
    hex: "#000000",
    inkMark: true,
    path: "M14.679 0c4.648 0 7.413 2.765 7.413 6.434s-2.765 6.434-7.413 6.434H12.33L24 24h-8.245l-8.88-8.44c-.636-.588-.93-1.273-.93-1.86 0-.831.587-1.565 1.713-1.883l4.574-1.224c1.737-.465 2.936-1.81 2.936-3.572 0-2.153-1.761-3.4-3.939-3.4H0V0z",
  },
  calcom: {
    webUrl: "https://app.cal.com",
    name: "Cal.com",
    hex: "#292929",
    inkMark: true,
    aliases: ["cal-com", "cal.com", "caldotcom", "cal"],
    path: "M2.408 14.488C1.035 14.488 0 13.4 0 12.058c0-1.346.982-2.443 2.408-2.443.758 0 1.282.233 1.691.765l-.66.55a1.343 1.343 0 0 0-1.03-.442c-.93 0-1.44.711-1.44 1.57 0 .86.559 1.557 1.44 1.557.413 0 .765-.147 1.043-.443l.651.573c-.391.51-.929.743-1.695.743zM6.948 10.913h.89v3.49h-.89v-.51c-.185.362-.493.604-1.083.604-.943 0-1.695-.82-1.695-1.826 0-1.007.752-1.825 1.695-1.825.585 0 .898.241 1.083.604zm.026 1.758c0-.546-.374-.998-.964-.998-.568 0-.938.457-.938.998 0 .528.37.998.938.998.586 0 .964-.456.964-.998zM8.467 9.503h.89v4.895h-.89zM9.752 13.937a.53.53 0 0 1 .542-.528c.313 0 .533.242.533.528a.527.527 0 0 1-.533.537.534.534 0 0 1-.542-.537zM14.23 13.839c-.33.403-.832.658-1.426.658a1.806 1.806 0 0 1-1.84-1.826c0-1.007.778-1.825 1.84-1.825.572 0 1.07.241 1.4.622l-.687.577c-.172-.215-.396-.376-.713-.376-.568 0-.938.456-.938.998 0 .541.37.997.938.997.343 0 .58-.179.757-.42zM14.305 12.671c0-1.007.78-1.825 1.84-1.825 1.061 0 1.84.818 1.84 1.825 0 1.007-.779 1.826-1.84 1.826-1.06-.005-1.84-.82-1.84-1.826zm2.778 0c0-.546-.37-.998-.938-.998-.568-.004-.937.452-.937.998 0 .542.37.998.937.998.568 0 .938-.456.938-.998zM24 12.269v2.13h-.89v-1.911c0-.604-.281-.864-.704-.864-.396 0-.678.197-.678.864v1.91h-.89v-1.91c0-.604-.285-.864-.704-.864-.396 0-.744.197-.744.864v1.91h-.89v-3.49h.89v.484c.185-.376.52-.564 1.035-.564.489 0 .898.241 1.123.649.224-.417.554-.65 1.153-.65.731.005 1.299.56 1.299 1.442z",
  },
  // Sources named by the service a person knows (Sources wave 9783abbc,
  // defect 6). No mark vendored yet: the neutral glyph in the surrounding ink
  // until each brand's asset is vendored, never a guessed colour.
  fireflies: {
    webUrl: "https://app.fireflies.ai",
    name: "Fireflies.ai",
    inkMark: true,
    aliases: ["fireflies-ai", "firefliesai"],
    path: null,
  },
  canva: {
    webUrl: "https://www.canva.com",
    name: "Canva",
    inkMark: true,
    path: null,
  },
  mailgun: {
    webUrl: "https://app.mailgun.com",
    name: "Mailgun",
    inkMark: true,
    path: null,
  },
  // Apify is not in Simple Icons: the neutral glyph until its asset is licensed.
  apify: {
    webUrl: "https://console.apify.com",
    name: "Apify",
    inkMark: true,
    path: null,
  },
  // Not brands: a call to a web address with no known service, and a hook a
  // site posts to. Named so no surface invents a label for them.
  webhook: {
    name: "Webhook",
    inkMark: true,
    path: null,
  },
  http: {
    name: "Web address",
    inkMark: true,
    path: null,
  },
} as const satisfies Record<string, ServiceMarkDef>;

export type ServiceId = keyof typeof SERVICE_MARKS;

/**
 * Neutral glyph (a ring around a dot, even-odd filled) for an unknown service
 * or one with no vendorable mark. Deliberately not any brand's shape.
 */
export const GENERIC_SERVICE_PATH =
  "M12 2a10 10 0 1 0 0 20a10 10 0 1 0 0-20Zm0 2.5a7.5 7.5 0 1 1 0 15a7.5 7.5 0 1 1 0-15ZM12 9a3 3 0 1 0 0 6a3 3 0 1 0 0-6Z";

const REGISTRY: Readonly<Record<string, ServiceMarkDef>> = SERVICE_MARKS;

const ALIAS_TO_ID: ReadonlyMap<string, string> = new Map(
  Object.entries(REGISTRY).flatMap(([id, def]) =>
    (def.aliases ?? []).map((alias) => [alias, id] as const)
  )
);

/** Canonical registry id for a loose service id, or `null` when unknown. */
export function normalizeServiceId(
  raw: string | null | undefined
): ServiceId | null {
  const key = (raw ?? "").trim().toLowerCase();
  if (!key) return null;
  if (Object.prototype.hasOwnProperty.call(REGISTRY, key))
    return key as ServiceId;
  return (ALIAS_TO_ID.get(key) as ServiceId | undefined) ?? null;
}

/**
 * GitHub is ONE source, connected through the Control Plane's VERIFIED
 * code-host connection (finding 63c42dc7), never through a broker row: every
 * GitHub provider key a catalog may name (`github`, `github-app`, ...) takes
 * that path. ONE rule for the server (catalog, market connect) and pod admin.
 */
export function isCodeHostProvider(id: string | null | undefined): boolean {
  if (!id) return false;
  const key = id.toLowerCase();
  return (
    key === "github" ||
    key.startsWith("github-") ||
    normalizeServiceId(id) === "github"
  );
}

/** Where the person lands after connecting GitHub when no page is named. */
export const CODE_HOST_DEFAULT_RETURN_TO = "/sources";

/** The pod admin areas a GitHub connect may bring the person back to. */
const CODE_HOST_RETURN_AREAS = [
  "sources",
  "settings",
  "marketplace",
  "applications",
  "agents",
  "approvals",
  "projects",
  "proposal",
  "review",
  "home",
  "connect",
  "my-connections",
];

/**
 * The page a GitHub connect returns to, or `null` when it is not one: a path
 * of ONE pod admin area (allow-list), starting with a single `/`, never a
 * host, scheme, backslash, control or space character, at most 256 long. The
 * pod checks it when asked (`preferences.connectCodeHost`) and again when it
 * redirects (`/admin/code-host`): the same rule, never a second copy.
 */
export function safeCodeHostReturnTo(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 256) return null;
  const m = /^\/([a-z0-9-]+)(?:[/?#][\x21-\x7e]*)?$/.exec(raw);
  if (!m || !CODE_HOST_RETURN_AREAS.includes(m[1]!)) return null;
  // No `//` or `\` anywhere in the path part (an open-redirect shape).
  if (/\/\/|\\/.test(raw)) return null;
  return raw;
}

/** `nango://google-calendar` → `google-calendar`; `vault://<uuid>` names no service. */
const CREDENTIAL_SERVICE = /^(?:nango|messaging|oauth):\/\/([a-z0-9._-]+)/i;

/** A loose name tried whole, then dashed (`google_calendar`), then by its first word (`hetzner_cloud`). */
function serviceIdOfName(raw: string | null | undefined): ServiceId | null {
  const name = (raw ?? "").trim().toLowerCase();
  if (!name) return null;
  return (
    normalizeServiceId(name) ??
    normalizeServiceId(name.replace(/[_\s]+/g, "-")) ??
    normalizeServiceId(name.split(/[^a-z0-9]+/)[0])
  );
}

/** `api.stripe.com` → `stripe`; `https://hetzner.cloud/v1` → `hetzner`. */
function serviceIdOfHost(raw: string | null | undefined): ServiceId | null {
  const text = (raw ?? "").trim().toLowerCase();
  if (!text) return null;
  const host = text.replace(/^[a-z][a-z0-9+.-]*:\/\//, "").split(/[/?#:]/)[0]!;
  const labels = host.split(".").filter(Boolean);
  if (labels.length < 2) return null;
  return normalizeServiceId(labels[labels.length - 2]);
}

/**
 * The service an action on the outside world lands on, from what the pod
 * knows of its destination: the connector or tool name (`provider`), the
 * credential it runs with (`credentialRef`, `nango://<provider>`), the web
 * address it calls (`host`). Tried in that order; `null` when none names a
 * known service (the caller draws the neutral mark with its own name, never
 * a guess). A secret's reference (`vault://…`) names no service.
 */
export function resolveServiceIdFor(destination: {
  provider?: string | null;
  credentialRef?: string | null;
  host?: string | null;
}): ServiceId | null {
  const fromCredential = CREDENTIAL_SERVICE.exec(
    (destination.credentialRef ?? "").trim()
  )?.[1];
  return (
    serviceIdOfName(destination.provider) ??
    serviceIdOfName(fromCredential) ??
    serviceIdOfHost(destination.host)
  );
}

export interface ResolvedServiceMark {
  /** Canonical id when known, else the trimmed input. */
  readonly id: string;
  readonly known: boolean;
  /** Accessible / display name — never a raw id. */
  readonly name: string;
  /** Path to draw on a 24×24 viewBox. */
  readonly path: string;
  readonly fillRule: "nonzero" | "evenodd";
  /** Brand hex, or `"currentColor"` (mono variant, ink marks, unknown ids). */
  readonly fill: string;
}

/**
 * Resolve a service id to exactly what a renderer draws. Unknown ids never
 * throw and never leak: neutral glyph + humanized name, in the surrounding ink.
 */
export function resolveServiceMark(
  raw: string | null | undefined,
  variant: ServiceMarkVariant = "color"
): ResolvedServiceMark {
  const id = normalizeServiceId(raw);
  if (!id) {
    const token = (raw ?? "").trim();
    return {
      id: token,
      known: false,
      name: token ? humanizeToken(token) : "",
      path: GENERIC_SERVICE_PATH,
      fillRule: "evenodd",
      fill: "currentColor",
    };
  }
  const def: ServiceMarkDef = SERVICE_MARKS[id];
  const fill =
    variant === "mono" || def.inkMark || !def.hex ? "currentColor" : def.hex;
  return {
    id,
    known: true,
    name: def.name,
    path: def.path ?? GENERIC_SERVICE_PATH,
    fillRule: def.path ? "nonzero" : "evenodd",
    fill,
  };
}

/** The service's web app URL, or `null` (unknown id, or no single web home). */
export function resolveServiceWebUrl(
  raw: string | null | undefined
): string | null {
  const id = normalizeServiceId(raw);
  if (!id) return null;
  const def: ServiceMarkDef = SERVICE_MARKS[id];
  return def.webUrl ?? null;
}

/**
 * The family of a service id (`google-calendar` is `google`), the id itself
 * when it declares none, `null` when the id is unknown.
 */
export function resolveServiceFamily(
  raw: string | null | undefined
): ServiceId | null {
  const id = normalizeServiceId(raw);
  if (!id) return null;
  const family = (SERVICE_MARKS[id] as ServiceMarkDef).family;
  return normalizeServiceId(family) ?? id;
}

/** Display name for a service id (unknown ⇒ humanized, never raw). */
export function resolveServiceName(raw: string | null | undefined): string {
  return resolveServiceMark(raw, "mono").name;
}

/** `claude-code`, `codex`, `chatgpt_desktop`: lower-case, no space. */
const TOKEN_SHAPED = /^[a-z0-9]+(?:[-_.][a-z0-9]+)*$/;

/**
 * An AGENT's display name, at its source: its own name when a person gave it
 * one, else its type as the rosters name it ("Claude Code", "Orchestrator").
 * An agent registered with its type token as its name (`claude-code`, a
 * client that named itself by slug) counts as unnamed, so no surface has to
 * humanize a slug ("Claude-code"). Narrow on purpose, a real name is never
 * replaced: only a name that IS the agent's type, or that is token-shaped AND
 * a known service id. A type that is already a written name ("Claude
 * (Web)") is kept as written. Undefined when there is nothing to name it by.
 */
export function resolveAgentName(agent: {
  name?: string | null;
  agentType?: string | null;
}): string | undefined {
  const own = agent.name?.trim() || "";
  const type = agent.agentType?.trim() || "";
  const ownIsToken =
    own !== "" &&
    ((type !== "" && own.toLowerCase() === type.toLowerCase()) ||
      (TOKEN_SHAPED.test(own) && normalizeServiceId(own) !== null));
  if (own && !ownIsToken) return own;
  const token = type || own;
  if (!token) return undefined;
  // A type already written as a name ("Claude (Web)") is shown as written:
  // only a token (`claude-code`, `orchestrator`) or a known service id is
  // named through the registry, so a written name is never re-cased.
  return TOKEN_SHAPED.test(token) || normalizeServiceId(token) !== null
    ? resolveServiceName(token)
    : token;
}

/**
 * The services that BROKER a connection rather than being what a person
 * connected (founder default 3, Sources wave 9783abbc: a source is named by
 * the service mark the person recognises, "Google", "LinkedIn"; the broker is
 * named only in descriptions). Key = the broker's token as it appears in a
 * credential scheme (`nango://…`) or a capability name ("Nango — Google
 * Workspace"); value = how the broker writes its name.
 */
export const CONNECTION_BROKERS = {
  nango: "Nango",
  unipile: "Unipile",
} as const;

export type ConnectionBrokerId = keyof typeof CONNECTION_BROKERS;

/** A capability name that leads with a broker ("Nango — Google Workspace", "Unipile: Mail"). */
const BROKER_PREFIX = new RegExp(
  `^\\s*(?:${Object.keys(CONNECTION_BROKERS).join("|")})\\s*[\u2014\u2013:|-]\\s*(.+)$`,
  "i"
);

/**
 * A capability name with a leading broker removed ("Nango - Google Calendar"
 * is "Google Calendar"); the name itself when it leads with none; `null` when
 * blank. The ONE rule for a package's own name.
 */
export function stripConnectionBroker(
  capabilityName: string | null | undefined
): string | null {
  const named = (capabilityName ?? "").trim();
  if (!named) return null;
  return BROKER_PREFIX.exec(named)?.[1]?.trim() || named;
}

/** Words a hand-made hook's name may add after the service's own name. */
const HOOK_NAME_FILLER = new Set([
  "webhook",
  "webhooks",
  "hook",
  "hooks",
  "changes",
  "events",
  "event",
  "alerts",
  "notifications",
  "updates",
  "activity",
]);

/**
 * The service a hand-made hook's NAME says it is for, or `null`. Rule: the
 * name is a service's name or alias, optionally followed only by filler words
 * ("GitHub", "GitHub changes", "Google Calendar events" join; "Linear
 * regression alerts" does not, because "regression" is not filler).
 */
export function resolveServiceIdForHookName(
  name: string | null | undefined
): ServiceId | null {
  const words = (name ?? "")
    .toLowerCase()
    .split(/[^a-z0-9.]+/)
    .filter(Boolean);
  while (words.length > 1 && HOOK_NAME_FILLER.has(words[words.length - 1]!)) {
    words.pop();
  }
  if (words.length === 0) return null;
  return (
    normalizeServiceId(words.join(" ")) ??
    normalizeServiceId(words.join("-")) ??
    normalizeServiceId(words.join("_"))
  );
}

/** Does `text` name a broker (as a whole word)? */
export function namesConnectionBroker(
  text: string | null | undefined
): boolean {
  const words = (text ?? "").toLowerCase().split(/[^a-z0-9]+/);
  return Object.keys(CONNECTION_BROKERS).some((b) => words.includes(b));
}

/**
 * The ONE name of a source connection, on every surface (Sources wave
 * 9783abbc, defect 6). Tried in order:
 *   1. the service the connection's tool declares (`metadata.service`);
 *   2. the service its provider or credential names (`resolveServiceIdFor`);
 *   3. its capability's name with a leading broker removed;
 *   4. `fallback` (the caller's honest words for what it knows, e.g. "A
 *      connection whose tool was removed"), else the provider humanized,
 *      else "Connection".
 * Never null, never a broker's name where a service is known.
 */
export function sourceDisplayName(source: {
  provider?: string | null;
  credentialRef?: string | null;
  service?: string | null;
  capabilityName?: string | null;
  fallback?: string | null;
}): string {
  const id =
    normalizeServiceId(source.service) ??
    resolveServiceIdFor({
      provider: source.provider,
      credentialRef: source.credentialRef,
    });
  if (id) return SERVICE_MARKS[id].name;
  const packageName = stripConnectionBroker(source.capabilityName);
  if (packageName) return packageName;
  const fallback = source.fallback?.trim();
  if (fallback) return fallback;
  const provider = (source.provider ?? "").trim();
  if (provider && !namesConnectionBroker(provider)) {
    return humanizeToken(provider);
  }
  return "Connection";
}

/** `console.developers.google.com` → `google.com` (the last two labels). */
function registrableDomain(host: string): string | null {
  const labels = host.toLowerCase().split(".").filter(Boolean);
  return labels.length >= 2 ? labels.slice(-2).join(".") : null;
}

/**
 * Is `url` an https address on the service's own domain (its `webUrl`'s
 * registrable domain)? What a provider's error text links to is followed only
 * then: a link to anywhere else is never offered as the fix.
 */
export function serviceOwnsUrl(
  service: string | null | undefined,
  url: string
): boolean {
  const home = resolveServiceWebUrl(service);
  if (!home) return false;
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return false;
  }
  if (target.protocol !== "https:") return false;
  const want = registrableDomain(new URL(home).hostname);
  return !!want && registrableDomain(target.hostname) === want;
}
