/**
 * `/connect`'s words (an app, the CLI or Claude asks to work with the
 * person's Synap), as catalogs (`@synap-core/types/i18n`): English is the
 * source and the type. Self-service: any member reads this page, so it
 * speaks plainly (founder, 15 Dec 2026, managed pods U6): no "pod", "MCP",
 * "Hub Protocol", "mint" or "control plane". A developer detail (an address
 * that is not allowed, a trace id) is shown below the plain sentence, as is.
 * DRAFT French ("vous"), awaiting the founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  eyebrow: "Synap",
  title: "Connect {label}",
  "app.raycast": "Raycast",
  "app.raycast.description": "Search and use Synap from Raycast on your Mac.",
  "app.cli": "Synap CLI",
  "app.cli.description": "Use Synap from your terminal and scripts.",
  "app.custom": "Another app",
  "app.custom.description": "Let another app work with your Synap.",
  "claude.description": "Let Claude (claude.ai) work with your Synap.",
  "client.description":
    "Let {client} work with your Synap. It gets its own access, which you can remove on its own at any time.",
  "idle.client":
    "{label} will work with your Synap. You won’t need to copy anything.",
  "idle.direct":
    "This creates a key for {label} and hands it over directly. You won’t need to copy anything.",
  "idle.copy": "This creates a key for {label} and shows it once, here.",
  "existing.notice":
    "{n, plural, one {{label} already has a key.} other {{label} already has # keys.}} Add a new one, or replace the old ones?",
  "existing.add": "Add a new key",
  "existing.replace": "Replace the old ones",
  "deliver.title": "It goes to",
  "deliver.refused": "This address isn’t allowed, so nothing can be created.",
  connect: "Connect",
  connecting: "Connecting…",
  "connected.title": "Connected",
  "connected.opening": "Opening {label}…",
  "failed.title": "Couldn’t connect {label}",
  "failed.headline": "Couldn’t connect",
  "failed.refusedAddress":
    "This connection asks to go to an address your Synap doesn’t allow, so nothing was created. Ask your administrator.",
  "failed.noReturn":
    "This connection has no address to return to, so nothing was created. Ask your administrator.",
  "failed.referenceLabel": "Reference",
  "failed.detail": "What the pod answered",
  "failed.trace": "See the details",
  "copy.title": "Copy this key now",
  "copy.hint": "It is shown only once.",
  "copy.button": "Copy key",
  "copy.done": "Copied",
  "copy.toast": "Key copied",
  "copy.failed": "Couldn’t copy. Select the key and copy it yourself.",
  "done.address": "Address:",
  "done.space": "Space:",
  "done.spaceId": "Space ID",
} as const;

export const fr: Catalog<typeof en> = {
  eyebrow: "Synap",
  title: "Connecter {label}",
  "app.raycast": "Raycast",
  "app.raycast.description":
    "Cherchez et utilisez Synap depuis Raycast sur votre Mac.",
  "app.cli": "Synap CLI",
  "app.cli.description": "Utilisez Synap depuis votre terminal et vos scripts.",
  "app.custom": "Une autre application",
  "app.custom.description":
    "Laissez une autre application travailler avec votre Synap.",
  "claude.description":
    "Laissez Claude (claude.ai) travailler avec votre Synap.",
  "client.description":
    "Laissez {client} travailler avec votre Synap. Il reçoit son propre accès, que vous pouvez retirer à part, à tout moment.",
  "idle.client":
    "{label} travaillera avec votre Synap. Vous n’aurez rien à copier.",
  "idle.direct":
    "Une clé est créée pour {label} et lui est transmise directement. Vous n’aurez rien à copier.",
  "idle.copy":
    "Une clé est créée pour {label} et s’affiche une seule fois, ici.",
  "existing.notice":
    "{n, plural, one {{label} a déjà une clé.} other {{label} a déjà # clés.}} En ajouter une nouvelle, ou remplacer les anciennes ?",
  "existing.add": "Ajouter une clé",
  "existing.replace": "Remplacer les anciennes",
  "deliver.title": "Elle sera envoyée à",
  "deliver.refused":
    "Cette adresse n’est pas autorisée : rien ne peut être créé.",
  connect: "Connecter",
  connecting: "Connexion…",
  "connected.title": "Connecté",
  "connected.opening": "Ouverture de {label}…",
  "failed.title": "Impossible de connecter {label}",
  "failed.headline": "Connexion impossible",
  "failed.refusedAddress":
    "Cette connexion veut aller vers une adresse que votre Synap n’autorise pas : rien n’a été créé. Demandez à votre administrateur.",
  "failed.noReturn":
    "Cette connexion n’a pas d’adresse de retour : rien n’a été créé. Demandez à votre administrateur.",
  "failed.referenceLabel": "Référence",
  "failed.detail": "Réponse du pod",
  "failed.trace": "Voir le détail",
  "copy.title": "Copiez cette clé maintenant",
  "copy.hint": "Elle ne s’affiche qu’une fois.",
  "copy.button": "Copier la clé",
  "copy.done": "Copiée",
  "copy.toast": "Clé copiée",
  "copy.failed":
    "Impossible de copier. Sélectionnez la clé et copiez-la vous-même.",
  "done.address": "Adresse :",
  "done.space": "Espace :",
  "done.spaceId": "Identifiant de l’espace",
};
