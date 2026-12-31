/**
 * The words of "change what a key may do" (the Keys drawer's door and the
 * editor it opens) and of a key's status, as catalogs (`@synap-core/types/i18n`): English is the
 * source and the type. DRAFT French ("vous"), awaiting the founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "detail.prefix": "Key prefix",
  "detail.unnamedSpace": "Unnamed space",
  "detail.someone": "someone",
  "edit.open": "Change what it may do",
  "edit.title": "Change what {name} may do",
  "edit.intro":
    "Tick what it may read, create, change or delete, and where. Nothing is saved until you confirm.",
  "edit.grant": "Access {n}",
  "edit.unchanged": "Nothing has changed yet.",
  "edit.added": "Adds: {list}.",
  "edit.removed": "Takes away: {list}.",
  "edit.place": "Changes where it may act.",
  "edit.widens": "This gives the key more than it has now.",
  "edit.more": "{list} and {n} more",
  "edit.empty":
    "A key keeps at least one permission. To stop it altogether, revoke it.",
  "edit.cancel": "Cancel",
  "edit.save": "Save changes",
  "edit.retry": "Try again",
  "edit.saved": "Saved. {name} now has the access you chose.",
  "edit.failed": "Couldn’t change what this key may do",
  "edit.loadFailed": "Couldn’t load this key’s access.",
  "edit.placesFailed": "Couldn’t load the spaces and projects to pick from.",
  "edit.loading": "Loading its access",
  "edit.app":
    "This key belongs to an app. Change its access on the app’s page.",
  "edit.appOpen": "Open the app",
  "edit.notYours":
    "Only the person this key belongs to, or a pod admin, can change what it may do.",
  "edit.whoFailed": "Couldn’t check whether you may change this key.",
  "edit.agentKeys": "Open its keys",
  "status.noAccess": "No access",
  "category.cli": "Command line",
  "category.service": "Service",
  "category.system": "System",
  "category.operator": "Operator",
  "podKey.mark": "acts as any member",
  "podKey.lead":
    "This key can act as any member of your pod and read what they can read.",
  "podKey.detail":
    "Give it only to something you run yourself, and revoke it when you no longer need it.",
  "space.none": "No key matches in this space.",
} as const;

export const fr: Catalog<typeof en> = {
  "detail.prefix": "Préfixe de la clé",
  "detail.unnamedSpace": "Espace sans nom",
  "detail.someone": "quelqu’un",
  "edit.open": "Modifier ce qu’elle peut faire",
  "edit.title": "Modifier ce que peut faire {name}",
  "edit.intro":
    "Cochez ce qu’elle peut lire, créer, modifier ou supprimer, et où. Rien n’est enregistré tant que vous ne confirmez pas.",
  "edit.grant": "Accès {n}",
  "edit.unchanged": "Rien n’a encore changé.",
  "edit.added": "Ajoute : {list}.",
  "edit.removed": "Retire : {list}.",
  "edit.place": "Change l’endroit où elle peut agir.",
  "edit.widens": "Cette clé aura plus de droits qu’aujourd’hui.",
  "edit.more": "{list} et {n} autres",
  "edit.empty":
    "Une clé garde au moins une permission. Pour l’arrêter complètement, révoquez-la.",
  "edit.cancel": "Annuler",
  "edit.save": "Enregistrer les changements",
  "edit.retry": "Réessayer",
  "edit.saved": "Enregistré. {name} a maintenant l’accès que vous avez choisi.",
  "edit.failed": "Impossible de modifier ce que cette clé peut faire",
  "edit.loadFailed": "Impossible de charger l’accès de cette clé.",
  "edit.placesFailed":
    "Impossible de charger les espaces et projets à choisir.",
  "edit.loading": "Chargement de son accès",
  "edit.app":
    "Cette clé appartient à une application. Modifiez son accès sur la page de l’application.",
  "edit.appOpen": "Ouvrir l’application",
  "edit.notYours":
    "Seule la personne à qui appartient cette clé, ou un administrateur du pod, peut modifier ce qu’elle peut faire.",
  "edit.whoFailed": "Impossible de vérifier si vous pouvez modifier cette clé.",
  "edit.agentKeys": "Ouvrir ses clés",
  "status.noAccess": "Aucun accès",
  "category.cli": "Ligne de commande",
  "category.service": "Service",
  "category.system": "Système",
  "category.operator": "Opérateur",
  "podKey.mark": "agit comme n’importe quel membre",
  "podKey.lead":
    "Cette clé peut agir comme n’importe quel membre de votre pod et lire ce qu’il peut lire.",
  "podKey.detail":
    "Ne la donnez qu’à quelque chose que vous faites tourner vous-même, et révoquez-la quand vous n’en avez plus besoin.",
  "space.none": "Aucune clé de cet espace ne correspond.",
};

export const KEYS_CATALOGS = { en, fr };
