/**
 * The guided install's words (the package page: its step rail and each step),
 * as catalogs (`@synap-core/types/i18n`): English is the source and the type.
 * Object nouns ("tool", "action", "kind") are not here: they come from the
 * vocabulary door (`resolveObjectNoun`). DRAFT French ("vous"), awaiting the
 * founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "rail.adding": "Adding {name}",
  "rail.updating": "Updating {name}",
  "rail.label": "Steps",
  "rail.change": "Change",
  "rail.done": "Done",
  "rail.attention": "Needs you",
  "rail.reassure": "Nothing is written until you add it.",
  "rail.reassure.update": "Nothing changes until you update.",
  "rail.position": "Step {n} of {total}: {label}",

  "step.where": "Where it applies",
  "step.setup": "One thing to set up first",
  "step.add": "Add it",
  "step.ready": "Added",
  "step.sent": "Sent for review",
  "step.news": "What's new",
  "step.reviewUpdate": "Review the update",
  "step.updated": "Updated",

  "where.podWide": "Everywhere",
  "where.creates": "Creates its own space",
  "where.ask": "Pick the space it goes into.",
  "where.label": "Space",
  "where.placeholder": "Choose a space",
  "where.loading": "Loading spaces…",
  "where.failed": "Couldn't list the spaces.",
  "where.continue": "Continue",

  "what.noPreview": "This package couldn't be checked. Nothing was written.",
  "what.checking": "Checking it…",

  "what.outcomes": "What it gives you",

  "connect.recommended": "Recommended",
  "connect.wayAccount": "Your {service} account",
  "connect.wayKey": "A key",
  "connect.actsBot": "Acts as {service}'s app, not as you.",
  "connect.actsPerson": "Acts as you on {service}.",
  "connect.givesEvents": "Also tells Synap when something happens there.",
  "connect.gives": "Also gives: {what}",
  "connect.podWide": "One connection for everyone, made by an admin.",
  "connect.others":
    "{n, plural, one {# other way to connect} other {# other ways to connect}}",
  "connect.othersWhen":
    "Another way is chosen on the tool's page once it is added.",
  "connect.kept": "The connection stays, even if you stop here.",

  "add.where": "Applies to: {where}",
  "add.without": "Add without connecting",

  "setup.check": "Check again",

  "ready.tryTitle": "Try it on your data",
  "ready.try": "Try it",
  "ready.tryAgain": "Try again",
  "ready.tryFound":
    "{n, plural, =0 {It ran: nothing found.} one {It ran and found # item.} other {It ran and found # items.}}",
  "ready.tryRaw": "It ran. What it answered:",
  "ready.tryProposed": "A review was asked for before running it.",
  "ready.tryRefused": "It didn't run.",
  "ready.tryNoSpace": "Trying it needs a space to run in, and none is listed.",

  "review.addsWith": "Adds the {noun} {name} with {count}",
  "review.adds": "Adds the {noun} {name}",
  "review.addsMany": "Adds {count}",
  "review.creates": "Creates {count}",
  "review.reuses": "Reuses {count} you already have",
  "review.conflicts":
    "{n, plural, one {# kind conflicts and would be skipped} other {# kinds conflict and would be skipped}}",
  "review.conflict.item":
    "{name}: declared as {declared}, exists here as {existing}",
  "review.deferred":
    "{n, plural, one {# kind would be duplicated, not shared} other {# kinds would be duplicated, not shared}}",
  "review.scope":
    "{n, plural, one {# kind is reused as it is: the package's scope is not applied} other {# kinds are reused as they are: the package's scope is not applied}}",
  "review.links":
    "{n, plural, one {# relation would be dropped} other {# relations would be dropped}}",
  "review.orphans":
    "{n, plural, one {# view has no kind to show} other {# views have no kind to show}}",
  "review.errors":
    "{n, plural, one {# error in the package} other {# errors in the package}}",
  "review.noKinds": "No kinds change.",
  "review.pullsIn": "Also adds what it needs: {names}",
  "review.accounts":
    "Needs your own account: {names}. Without {n, plural, one {it} other {them}}, the rest is added and you can set {n, plural, one {it} other {them}} up later.",
  "review.seeThem": "See them",
  "review.details": "A few details",
  "review.before": "Before it installs: from {source}, not Synap",
  "review.provenance.official": "From the {source} catalog.",
  "review.provenance.added":
    "From the {source} catalog, a source an admin added.",
  "review.add": "Add {name}",
  "review.askAdmin": "Ask an admin to add it",
  "review.adding": "Adding…",
  "review.blocked": "It can't be added until the problems above are fixed.",
  "review.fill": "Fill in {fields} first.",
  "review.tick": "Tick each box above, then add it.",
  "review.failed": "It didn't go through. Nothing changed.",
  "review.retry": "Try again",

  "setup.field":
    "It needs {fields} before it can be added. Fill them in, then add it again.",
  "setup.fieldAction": "Fill them in",
  "setup.connect":
    "It needs your {service} account before it can be added. Connect it here, then add it again.",
  "setup.connectAny":
    "It needs an account before it can be added. An admin can connect it from the tool's page.",
  "setup.kept": "Nothing was written. Your choices are kept.",
  "setup.again": "Add it again",

  "ready.guidesOff":
    "{n, plural, one {1 guide came with this and is off: read it and turn it on.} other {# guides came with this and are off: read them and turn them on.}}",
  "ready.installed": "{name} is added.",
  "ready.askedAdmin": "Your request is waiting for an admin.",
  "ready.proposed":
    "Sent for review. It is added once someone with access approves it.",
  "ready.open": "Open {name}",
  "ready.openSpace": "Open the space",
  "ready.waits": "The space is there. It waits for: {needs}.",
  "ready.finish": "Finish it once that is set up",
  "ready.alsoApproval": "Part of it also waits for an approval.",
  "ready.openReview": "Open in Review",
  "ready.allTools": "All tools",
  "ready.done": "Done",
  "ready.firstSession": "First thing to do there: {title}",
  "ready.toolFailed": "Couldn't read the tool just added.",

  "truth.ready": "{name} is ready",
  "truth.notConnected": "Installed · not connected yet",
  "truth.notConnectedWhy":
    "Connect your {service} account so its actions can run.",
  "truth.waiting": "Waiting for {service}…",
  "truth.pending": "Installed · {service} waits on an approval",
  "truth.reconnect": "Needs you to reconnect",
  "truth.reconnectWhy":
    "Its access to {service} stopped working: reconnect so its actions can run.",
  "truth.connectFailed": "Connecting {service} didn't go through",
  "truth.unchecked": "Could not check the connection",
  "truth.uncheckedWhy":
    "It is installed, but whether {service} is connected couldn't be checked. Its actions may not run.",
  "truth.unavailable": "Installed · {service} can't be connected here yet",
  "truth.notOffered":
    "Installed · {service} isn't set up on the connection service yet",
  "truth.notOfferedMember": "Ask an admin to add it.",
  "truth.notOfferedAdmin":
    "Add the {service} integration to the connection service (Nango), then come back.",
  "truth.retry": "Try again",

  "update.version": "{from} → {to}",
} as const;

export const fr: Catalog<typeof en> = {
  "rail.adding": "Ajouter {name}",
  "rail.updating": "Mettre à jour {name}",
  "rail.label": "Étapes",
  "rail.change": "Modifier",
  "rail.done": "Fait",
  "rail.attention": "Vous attend",
  "rail.reassure": "Rien n’est écrit tant que vous ne l’ajoutez pas.",
  "rail.reassure.update": "Rien ne change tant que vous ne mettez pas à jour.",
  "rail.position": "Étape {n} sur {total} : {label}",

  "step.where": "Où il s’applique",
  "step.setup": "Une chose à préparer d’abord",
  "step.add": "L’ajouter",
  "step.ready": "Ajouté",
  "step.sent": "Envoyé pour vérification",
  "step.news": "Les nouveautés",
  "step.reviewUpdate": "Vérifier la mise à jour",
  "step.updated": "Mis à jour",

  "where.podWide": "Partout",
  "where.creates": "Crée son propre espace",
  "where.ask": "Choisissez l’espace où il va.",
  "where.label": "Espace",
  "where.placeholder": "Choisir un espace",
  "where.loading": "Chargement des espaces…",
  "where.failed": "Impossible de lister les espaces.",
  "where.continue": "Continuer",

  "what.noPreview": "Ce paquet n’a pas pu être vérifié. Rien n’a été écrit.",
  "what.checking": "Vérification…",

  "what.outcomes": "Ce qu’il vous apporte",

  "connect.recommended": "Recommandé",
  "connect.wayAccount": "Votre compte {service}",
  "connect.wayKey": "Une clé",
  "connect.actsBot": "Agit en tant qu’application {service}, pas en votre nom.",
  "connect.actsPerson": "Agit en votre nom sur {service}.",
  "connect.givesEvents": "Prévient aussi Synap quand quelque chose s’y passe.",
  "connect.gives": "Apporte aussi : {what}",
  "connect.podWide":
    "Une seule connexion pour tout le monde, faite par un administrateur.",
  "connect.others":
    "{n, plural, one {# autre façon de se connecter} other {# autres façons de se connecter}}",
  "connect.othersWhen":
    "Une autre façon se choisit sur la page de l’outil, une fois ajouté.",
  "connect.kept": "La connexion reste, même si vous vous arrêtez ici.",

  "add.where": "S’applique à : {where}",
  "add.without": "Ajouter sans connecter",

  "setup.check": "Vérifier à nouveau",

  "ready.tryTitle": "L’essayer sur vos données",
  "ready.try": "L’essayer",
  "ready.tryAgain": "Réessayer",
  "ready.tryFound":
    "{n, plural, =0 {Exécuté : rien trouvé.} one {Exécuté : # élément trouvé.} other {Exécuté : # éléments trouvés.}}",
  "ready.tryRaw": "Exécuté. Sa réponse :",
  "ready.tryProposed": "Une vérification est demandée avant de l’exécuter.",
  "ready.tryRefused": "Il ne s’est pas exécuté.",
  "ready.tryNoSpace":
    "Pour l’essayer, il faut un espace où l’exécuter, et aucun n’est listé.",

  "review.addsWith": "Ajoute l’{noun} {name} avec {count}",
  "review.adds": "Ajoute l’{noun} {name}",
  "review.addsMany": "Ajoute {count}",
  "review.creates": "Crée {count}",
  "review.reuses": "Réutilise {count} que vous avez déjà",
  "review.conflicts":
    "{n, plural, one {# type est en conflit et serait ignoré} other {# types sont en conflit et seraient ignorés}}",
  "review.conflict.item":
    "{name} : déclaré comme {declared}, existe ici comme {existing}",
  "review.deferred":
    "{n, plural, one {# type serait dupliqué, pas partagé} other {# types seraient dupliqués, pas partagés}}",
  "review.scope":
    "{n, plural, one {# type est réutilisé tel quel : la portée du paquet n’est pas appliquée} other {# types sont réutilisés tels quels : la portée du paquet n’est pas appliquée}}",
  "review.links":
    "{n, plural, one {# relation serait abandonnée} other {# relations seraient abandonnées}}",
  "review.orphans":
    "{n, plural, one {# vue n’a aucun type à montrer} other {# vues n’ont aucun type à montrer}}",
  "review.errors":
    "{n, plural, one {# erreur dans le paquet} other {# erreurs dans le paquet}}",
  "review.noKinds": "Aucun type ne change.",
  "review.pullsIn": "Ajoute aussi ce dont il a besoin : {names}",
  "review.accounts":
    "Nécessite votre propre compte : {names}. Sans cela, le reste est ajouté et vous pourrez le configurer plus tard.",
  "review.seeThem": "Les voir",
  "review.details": "Quelques détails",
  "review.before": "Avant l’installation : depuis {source}, pas Synap",
  "review.provenance.official": "Depuis le catalogue {source}.",
  "review.provenance.added":
    "Depuis le catalogue {source}, une source ajoutée par un administrateur.",
  "review.add": "Ajouter {name}",
  "review.askAdmin": "Demander à un administrateur de l’ajouter",
  "review.adding": "Ajout…",
  "review.blocked":
    "Il ne peut pas être ajouté tant que les problèmes ci-dessus ne sont pas réglés.",
  "review.fill": "Remplissez d’abord {fields}.",
  "review.tick": "Cochez chaque case ci-dessus, puis ajoutez-le.",
  "review.failed": "Cela n’a pas abouti. Rien n’a changé.",
  "review.retry": "Réessayer",

  "setup.field":
    "Il lui faut {fields} avant d’être ajouté. Remplissez-les, puis ajoutez-le à nouveau.",
  "setup.fieldAction": "Les remplir",
  "setup.connect":
    "Il lui faut votre compte {service} avant d’être ajouté. Connectez-le ici, puis ajoutez-le à nouveau.",
  "setup.connectAny":
    "Il lui faut un compte avant d’être ajouté. Un administrateur peut le connecter depuis la page de l’outil.",
  "setup.kept": "Rien n’a été écrit. Vos choix sont conservés.",
  "setup.again": "L’ajouter à nouveau",

  "ready.guidesOff":
    "{n, plural, one {1 guide est arrivé avec ce paquet et il est désactivé : lisez-le, puis activez-le.} other {# guides sont arrivés avec ce paquet et ils sont désactivés : lisez-les, puis activez-les.}}",
  "ready.installed": "{name} est ajouté.",
  "ready.askedAdmin": "Votre demande attend un administrateur.",
  "ready.proposed":
    "Envoyé pour vérification. Il est ajouté dès qu’une personne autorisée l’approuve.",
  "ready.open": "Ouvrir {name}",
  "ready.openSpace": "Ouvrir l’espace",
  "ready.waits": "L’espace est là. Il attend : {needs}.",
  "ready.finish": "Le terminer une fois que c’est configuré",
  "ready.alsoApproval": "Une partie attend aussi une approbation.",
  "ready.openReview": "Ouvrir dans À vérifier",
  "ready.allTools": "Tous les outils",
  "ready.done": "Terminé",
  "ready.firstSession": "Première chose à y faire : {title}",
  "ready.toolFailed": "Impossible de lire l’outil qui vient d’être ajouté.",

  "truth.ready": "{name} est prêt",
  "truth.notConnected": "Installé · pas encore connecté",
  "truth.notConnectedWhy":
    "Connectez votre compte {service} pour que ses actions puissent s’exécuter.",
  "truth.waiting": "En attente de {service}…",
  "truth.pending": "Installé · {service} attend une approbation",
  "truth.reconnect": "Vous devez le reconnecter",
  "truth.reconnectWhy":
    "Son accès à {service} ne fonctionne plus : reconnectez-le pour que ses actions puissent s’exécuter.",
  "truth.connectFailed": "La connexion à {service} n’a pas abouti",
  "truth.unchecked": "Impossible de vérifier la connexion",
  "truth.uncheckedWhy":
    "Il est installé, mais impossible de savoir si {service} est connecté. Ses actions risquent de ne pas s’exécuter.",
  "truth.unavailable":
    "Installé · {service} ne peut pas encore être connecté ici",
  "truth.notOffered":
    "Installé · {service} n’est pas encore configuré sur le service de connexion",
  "truth.notOfferedMember": "Demandez à un administrateur de l’ajouter.",
  "truth.notOfferedAdmin":
    "Ajoutez l’intégration {service} au service de connexion (Nango), puis revenez ici.",
  "truth.retry": "Réessayer",

  "update.version": "{from} → {to}",
};
