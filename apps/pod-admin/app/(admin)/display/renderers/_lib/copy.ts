/**
 * Settings › Renderers' words (`/settings/renderers`), as catalogs
 * (`@synap-core/types/i18n`): English is the source and the type. DRAFT
 * French ("vous"), awaiting the founder's review. Kept here because Building
 * blocks and Interfaces name a renderer with them too; the page's name is the
 * shell's (`settings.page.renderers`). "Install", "Update" and "Undo" are the
 * vocabulary's (`resolveActionLabel`), not here.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "page.description": "What turns your data into boards, pages and cards.",
  "page.blocks": "See the building blocks these screens are made of",
  "renderers.title": "Installed",
  "renderers.hint": "What draws your pod’s cards and boards in this console",
  "renderers.name": "Synap’s renderers",
  "renderers.version": "Installed {date}",
  "renderers.version.undated": "Installed",
  "renderers.version.justInstalled": "Installed just now",
  "renderers.version.detail": "Version {version}",
  "renderers.whatsNew.installed": "What’s new in this version",
  "renderers.whatsNew.available": "What’s new in this update",
  "renderers.none": "Plain cards until installed",
  "renderers.other": "{slug} {version}",
  "renderers.other.why":
    "Another pack draws this pod. Synap’s renderers install beside it, and the pod’s default pack stays as it is.",
  "renderers.state.none": "Not installed",
  "renderers.state.other": "Other renderers",
  "renderers.state.available": "Update available",
  "renderers.state.needsPod": "Needs a newer pod",
  "renderers.state.paused": "Updates paused",
  "renderers.action.reinstall": "Reinstall latest",
  "renderers.action.pause": "Pause updates",
  "renderers.action.resume": "Resume updates",
  "renderers.action.updatePod": "Update the pod first",
  "renderers.plan.gives":
    "Synap’s full renderer draws your boards, tables, calendars, documents and pages, and is kept up to date for you. It comes with a Synap plan, or a licence for this pod.",
  "renderers.plan.ready":
    "This pod can have the full renderer now. Install it to draw all your boards and pages.",
  "renderers.plan.unknown":
    "Couldn’t ask Synap whether this pod already has a plan or a licence. If it does, choose Install it in the menu.",
  "renderers.plan.notEnrolled": "This pod isn’t enrolled with Synap yet.",
  "renderers.licence": "Licence",
  "renderers.plan.see": "See plans",
  "renderers.plan.ownerAdds": "The owner of this pod can add it.",
  "renderers.action.install": "Install it",
  "renderers.action.more": "More renderer actions",
  "renderers.action.undo.label": "Undo the update",
  "renderers.read.failed": "Couldn’t read which renderers this pod has.",
  "renderers.updates.failed": "Couldn’t check for renderer updates.",
  "renderers.proposed":
    "Request sent for review. It applies once someone with access approves it.",
  "renderers.proposed.open": "Open the request",
  "renderers.refused.byPass": "This pod tried on its own {when}.",
  "renderers.refused.plan_required":
    "Couldn’t install: needs a Synap plan that covers this pod.",
  "renderers.refused.pod_not_enrolled":
    "Couldn’t install: this pod isn’t enrolled with Synap yet. Run this on the machine that hosts it, then try again.",
  "renderers.refused.no_control_plane":
    "Couldn’t install: this pod isn’t connected to Synap.",
  "renderers.refused.insecure_control_plane":
    "Couldn’t install: this pod reaches Synap over an insecure address. The details say what to change.",
  "renderers.refused.pod_not_live":
    "Couldn’t install: Synap doesn’t see this pod running yet (suspended or still being set up). Try again once it is.",
  "renderers.refused.needs_newer_pod":
    "Couldn’t install: Synap’s current renderers need a newer version of this pod. Update the pod, then try again.",
  "renderers.refused.failed":
    "Couldn’t install Synap’s renderers. Nothing changed. Try again in a moment.",
  "renderers.update.available": "An update published {date} is available",
  "renderers.update.available.undated": "An update is available",
  "renderers.update.soak": "It applies on its own {when}.",
  "renderers.update.soakShortly": "It applies on its own shortly.",
  "renderers.update.autoOff":
    "Automatic updates are off on this pod: apply it when you’re ready.",
  "renderers.update.autoOff.door": "Auto-update",
  "renderers.update.settingUnreadable":
    "This pod’s update setting couldn’t be read, so it doesn’t apply on its own.",
  "renderers.update.paused": "You paused updates: apply it when you’re ready.",
  "renderers.update.requires":
    "It needs a newer version of this pod. Update the pod, and it applies.",
  "renderers.update.kit":
    "It waits for you: it drops kit parts another cell on this pod may use.",
  "renderers.update.undone":
    "You went back from it, so it doesn’t apply on its own.",
  "renderers.update.failed": "It didn’t apply on its own. Update to try again.",
  "renderers.update.frozen":
    "Synap’s catalog is paused, so it waits until it resumes.",
  "renderers.update.noOwner":
    "It applies on its own once this pod has an owner.",
  "renderers.update.conflict":
    "A newer version arrived meanwhile. The card now shows it.",
  "renderers.update.failedNow": "Couldn’t apply the update. Nothing changed.",
  "renderers.updated.auto": "Updated on its own {when}.",
  "renderers.updated.person": "Updated {when}.",
  "renderers.undone": "Back to the previous version.",
  "renderers.undo.conflict":
    "The renderers changed again since that update. Nothing was undone.",
  "renderers.undo.expired":
    "Undo is available for 30 days, and this update is older. Nothing was undone.",
  "renderers.undo.failed": "Couldn’t undo the update. Nothing changed.",
  "renderers.pause.failed": "Couldn’t change updates. Nothing changed.",

  "attention.held": "An update to Synap’s renderers is held",
  "attention.held.mark": "Held",
  "attention.refused": "Synap’s renderers couldn’t be installed or updated",
  "attention.refused.mark": "Refused",
  "attention.unchecked": "Not checked",

  "page.advanced": "Advanced",
  "trust.title": "Signature",
  "trust.hint":
    "Whether Synap’s catalog, where these renderers come from, is signed",
  "trust.name": "Synap’s catalog",
  "trust.signed": "Signed",
  "trust.signed.line": "Signed with key {fingerprint}",
  "trust.unsigned": "Not signed yet",
  "trust.held": "Held",
  "trust.read.failed": "Couldn’t read whether Synap’s catalog is signed.",
  "packs.title": "Packs",
  "packs.hint": "The renderer packs on this pod, and which one is the default",
  "packs.installed": "Installed {date}",
  "packs.installed.undated": "Installed",
  "packs.version": "Version {version}",
  "packs.default": "Default",
  "packs.action.more": "More for {name}",
  "packs.action.makeDefault": "Make default",
  "packs.action.remove": "Remove",
  "packs.remove.title": "Remove {name}?",
  "packs.remove.consequence":
    "Its cells stop drawing, and what it drew goes back to the default pack. It can be installed again from the catalog.",
  "packs.remove.failed": "Couldn’t remove this pack.",
  "packs.default.failed": "Couldn’t make this pack the default.",
  "packs.who.title": "What draws each type",
  "packs.who.hint":
    "What another pack can draw. Everything else is drawn by the default pack.",
  "packs.who.default": "Default pack ({name})",
  "packs.who.invite":
    "Add a second pack to choose which one draws each kind of content.",
  "packs.who.nothing":
    "No other pack declares anything to draw, so the default pack draws everything.",
  "packs.who.save": "Save",
  "packs.who.saved": "Saved. Pages draw with the new choices.",
  "packs.who.failed": "Couldn’t save these choices.",
  "packs.read.failed": "Couldn’t read the renderer packs.",
} as const;

export const fr: Catalog<typeof en> = {
  "page.description":
    "Ce qui transforme vos données en tableaux, pages et fiches.",
  "page.blocks": "Voir les briques dont ces écrans sont faits",
  "renderers.title": "Installés",
  "renderers.hint":
    "Ce qui dessine les fiches et les tableaux de votre pod dans cette console",
  "renderers.name": "Moteurs de rendu de Synap",
  "renderers.version": "Installés le {date}",
  "renderers.version.undated": "Installés",
  "renderers.version.justInstalled": "Installés à l’instant",
  "renderers.version.detail": "Version {version}",
  "renderers.whatsNew.installed": "Les nouveautés de cette version",
  "renderers.whatsNew.available": "Les nouveautés de cette mise à jour",
  "renderers.none": "De simples fiches tant qu’ils ne sont pas installés",
  "renderers.other": "{slug} {version}",
  "renderers.other.why":
    "Un autre pack dessine ce pod. Les moteurs de rendu de Synap s’installent à côté, et le pack par défaut du pod reste le même.",
  "renderers.state.none": "Non installé",
  "renderers.state.other": "Autres moteurs de rendu",
  "renderers.state.available": "Mise à jour disponible",
  "renderers.state.needsPod": "Demande un pod plus récent",
  "renderers.state.paused": "Mises à jour en pause",
  "renderers.action.reinstall": "Réinstaller la dernière version",
  "renderers.action.pause": "Mettre les mises à jour en pause",
  "renderers.action.resume": "Reprendre les mises à jour",
  "renderers.action.updatePod": "Mettre d’abord le pod à jour",
  "renderers.plan.gives":
    "Le moteur de rendu complet de Synap dessine vos tableaux, tables, calendriers, documents et pages, et reste à jour pour vous. Il est inclus dans un abonnement Synap, ou dans une licence pour ce pod.",
  "renderers.plan.ready":
    "Ce pod peut avoir le moteur de rendu complet dès maintenant. Installez-le pour dessiner tous vos tableaux et vos pages.",
  "renderers.plan.unknown":
    "Impossible de demander à Synap si ce pod a déjà un abonnement ou une licence. Si c’est le cas, choisissez Installer dans le menu.",
  "renderers.plan.notEnrolled":
    "Ce pod n’est pas encore inscrit auprès de Synap.",
  "renderers.licence": "Licence",
  "renderers.plan.see": "Voir les offres",
  "renderers.plan.ownerAdds": "Le propriétaire de ce pod peut l’ajouter.",
  "renderers.action.install": "Installer",
  "renderers.action.more": "Autres actions sur les moteurs de rendu",
  "renderers.action.undo.label": "Annuler la mise à jour",
  "renderers.read.failed":
    "Impossible de lire les moteurs de rendu installés sur ce pod.",
  "renderers.updates.failed":
    "Impossible de vérifier les mises à jour des moteurs de rendu.",
  "renderers.proposed":
    "Demande envoyée pour validation. Elle s’appliquera dès qu’une personne habilitée l’approuvera.",
  "renderers.proposed.open": "Ouvrir la demande",
  "renderers.refused.byPass": "Ce pod a essayé de lui-même {when}.",
  "renderers.refused.plan_required":
    "Installation impossible : il faut un abonnement Synap qui couvre ce pod.",
  "renderers.refused.pod_not_enrolled":
    "Installation impossible : ce pod n’est pas encore inscrit auprès de Synap. Lancez cette commande sur la machine qui l’héberge, puis réessayez.",
  "renderers.refused.no_control_plane":
    "Installation impossible : ce pod n’est pas relié à Synap.",
  "renderers.refused.insecure_control_plane":
    "Installation impossible : ce pod joint Synap par une adresse non sécurisée. Les détails indiquent quoi changer.",
  "renderers.refused.pod_not_live":
    "Installation impossible : Synap ne voit pas encore ce pod en marche (suspendu ou en cours de création). Réessayez quand il le sera.",
  "renderers.refused.needs_newer_pod":
    "Installation impossible : les moteurs de rendu actuels de Synap demandent une version plus récente de ce pod. Mettez le pod à jour, puis réessayez.",
  "renderers.refused.failed":
    "Impossible d’installer les moteurs de rendu de Synap. Rien n’a changé. Réessayez dans un instant.",
  "renderers.update.available":
    "Une mise à jour publiée le {date} est disponible",
  "renderers.update.available.undated": "Une mise à jour est disponible",
  "renderers.update.soak": "Elle s’appliquera d’elle-même {when}.",
  "renderers.update.soakShortly": "Elle s’appliquera d’elle-même sous peu.",
  "renderers.update.autoOff":
    "Les mises à jour automatiques sont désactivées sur ce pod : appliquez-la quand vous voulez.",
  "renderers.update.autoOff.door": "Mise à jour automatique",
  "renderers.update.settingUnreadable":
    "Le réglage de mise à jour de ce pod est illisible : elle ne s’applique donc pas d’elle-même.",
  "renderers.update.paused":
    "Les mises à jour sont en pause : appliquez-la quand vous voulez.",
  "renderers.update.requires":
    "Elle demande une version plus récente de ce pod. Mettez le pod à jour, et elle s’appliquera.",
  "renderers.update.kit":
    "Elle vous attend : elle retire des éléments du kit qu’une autre cellule de ce pod peut utiliser.",
  "renderers.update.undone":
    "Retour à la version précédente : elle ne s’applique donc plus d’elle-même.",
  "renderers.update.failed":
    "Elle ne s’est pas appliquée d’elle-même. Mettez à jour pour réessayer.",
  "renderers.update.frozen":
    "Le catalogue de Synap est en pause : elle attend qu’il reprenne.",
  "renderers.update.noOwner":
    "Elle s’appliquera d’elle-même dès que ce pod aura un propriétaire.",
  "renderers.update.conflict":
    "Une version plus récente est arrivée entre-temps. La carte l’affiche maintenant.",
  "renderers.update.failedNow":
    "Impossible d’appliquer la mise à jour. Rien n’a changé.",
  "renderers.updated.auto": "Mis à jour automatiquement {when}.",
  "renderers.updated.person": "Mis à jour {when}.",
  "renderers.undone": "Retour à la version précédente.",
  "renderers.undo.conflict":
    "Les moteurs de rendu ont de nouveau changé depuis cette mise à jour. Rien n’a été annulé.",
  "renderers.undo.expired":
    "L’annulation reste possible 30 jours, et cette mise à jour est plus ancienne. Rien n’a été annulé.",
  "renderers.undo.failed":
    "Impossible d’annuler la mise à jour. Rien n’a changé.",
  "renderers.pause.failed":
    "Impossible de modifier les mises à jour. Rien n’a changé.",

  "attention.held": "Une mise à jour des moteurs de rendu de Synap est bloquée",
  "attention.held.mark": "Bloquée",
  "attention.refused":
    "Les moteurs de rendu de Synap n’ont pas pu être installés ni mis à jour",
  "attention.refused.mark": "Refusé",
  "attention.unchecked": "Non vérifié",

  "page.advanced": "Avancé",
  "trust.title": "Signature",
  "trust.hint":
    "Si le catalogue de Synap, d’où viennent ces moteurs de rendu, est signé",
  "trust.name": "Catalogue de Synap",
  "trust.signed": "Signé",
  "trust.signed.line": "Signé avec la clé {fingerprint}",
  "trust.unsigned": "Pas encore signé",
  "trust.held": "Bloqué",
  "trust.read.failed": "Impossible de lire si le catalogue de Synap est signé.",
  "packs.title": "Packs",
  "packs.hint": "Les packs de rendu de ce pod, et celui par défaut",
  "packs.installed": "Installé le {date}",
  "packs.installed.undated": "Installé",
  "packs.version": "Version {version}",
  "packs.default": "Par défaut",
  "packs.action.more": "Plus pour {name}",
  "packs.action.makeDefault": "Définir par défaut",
  "packs.action.remove": "Retirer",
  "packs.remove.title": "Retirer {name} ?",
  "packs.remove.consequence":
    "Ses cellules ne dessinent plus, et ce qu’il dessinait revient au pack par défaut. Vous pourrez le réinstaller depuis le catalogue.",
  "packs.remove.failed": "Impossible de retirer ce pack.",
  "packs.default.failed": "Impossible de définir ce pack par défaut.",
  "packs.who.title": "Ce qui dessine chaque type",
  "packs.who.hint":
    "Ce qu’un autre pack peut dessiner. Tout le reste est dessiné par le pack par défaut.",
  "packs.who.default": "Pack par défaut ({name})",
  "packs.who.invite":
    "Ajoutez un deuxième pack pour choisir lequel dessine chaque type de contenu.",
  "packs.who.nothing":
    "Aucun autre pack ne déclare de contenu à dessiner : le pack par défaut dessine tout.",
  "packs.who.save": "Enregistrer",
  "packs.who.saved": "Enregistré. Les pages dessinent avec ces nouveaux choix.",
  "packs.who.failed": "Impossible d’enregistrer ces choix.",
  "packs.read.failed": "Impossible de lire les packs de rendu.",
};
