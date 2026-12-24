/**
 * Backups › Add a destination's words (ui-design 59dd5907 variant A rev. 2)
 * as catalogs (`@synap-core/types/i18n`): English is the source and the type.
 * DRAFT French ("vous"), awaiting the founder's review. A destination's name
 * is content: shown as typed, never translated.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  step: "Step {n} of 4",
  "where.title": "Where should copies go?",
  "where.vault": "Synap’s vault already keeps a copy.",
  "where.vault.open": "Open",
  "where.s3": "A storage provider",
  "where.s3.hint":
    "Backblaze B2, Cloudflare R2, Scaleway, AWS S3, Wasabi, or any S3-compatible storage.",
  "where.rest": "Your own backup server",
  "where.rest.hint": "A restic REST server you run.",
  "rest.defaultName": "My backup server",
  "where.later":
    "One of your computers, or another disk on this server, comes later.",
  cancel: "Cancel",
  continue: "Continue",
  back: "Back",
  "details.title": "Add {name}",
  "details.title.s3": "Add a storage provider",
  "details.title.rest": "Add your backup server",
  "field.name": "Name",
  "field.name.hint": "Backups and Settings show this name.",
  "field.provider": "Provider",
  "field.endpoint": "Endpoint",
  "field.endpoint.hint": "Shown in your provider’s bucket settings.",
  "field.bucket": "Bucket",
  "field.accessKey": "Access key",
  "field.secretKey": "Secret key",
  "field.secretKey.hint":
    "Kept in your pod’s vault, never shown again. A key that can read, write and list, but not delete, is safest.",
  "field.url": "Address of the repository",
  "field.url.hint": "For example https://backups.example.com:8000/pod",
  "field.username": "Username",
  "field.password": "Password",
  "field.password.hint": "Kept in your pod’s vault, never shown again.",
  "test.do": "Test the connection",
  "test.running": "Testing {name}…",
  "test.passed": "{name} works",
  "test.failed": "{name} did not pass the test",
  "test.step.reach": "Reached {name}",
  "test.step.write": "Wrote a test file",
  "test.step.read": "Read it back",
  "test.step.delete": "This key can also delete",
  "test.step.reach.no": "Could not reach {name}",
  "test.step.write.no": "Could not write",
  "test.step.read.no": "Could not read it back",
  "test.delete.title": "This key can delete copies",
  "test.delete.body":
    "If this pod were ever taken over, it could erase its own copies here. A key without delete is safer; your provider’s lifecycle rule then removes old copies. You can go on.",
  "test.failed.body":
    "Nothing was saved. Fix it at your provider or in the details, then test again.",
  "test.copy": "Make the first copy",
  "test.again": "Test again",
  "test.error": "The test could not run. Nothing was saved.",
  "copy.title": "{name} is added",
  "copy.running":
    "The first copy is running. Later copies only send what changed.",
  "copy.done": "The first copy is there.",
  "copy.failed":
    "The first copy failed: {detail}. It is tried again with the next copy.",
  "copy.unknown":
    "Couldn’t read how the first copy went. Backups says it once it can.",
  "copy.open": "Open {name}",
  "copy.back": "Back to Backups",
  "add.failed": "Couldn’t add {name}: nothing was saved.",
  "add.copyFailed":
    "{name} is added, but the first copy could not be asked for. It goes with the next copy.",
} as const;

export const fr: Catalog<typeof en> = {
  step: "Étape {n} sur 4",
  "where.title": "Où les copies doivent-elles aller ?",
  "where.vault": "Le coffre de Synap garde déjà une copie.",
  "where.vault.open": "Ouvrir",
  "where.s3": "Un fournisseur de stockage",
  "where.s3.hint":
    "Backblaze B2, Cloudflare R2, Scaleway, AWS S3, Wasabi, ou tout stockage compatible S3.",
  "where.rest": "Votre propre serveur de sauvegarde",
  "where.rest.hint": "Un serveur REST restic que vous gérez.",
  "rest.defaultName": "Mon serveur de sauvegarde",
  "where.later":
    "Un de vos ordinateurs, ou un autre disque de ce serveur, viendra plus tard.",
  cancel: "Annuler",
  continue: "Continuer",
  back: "Retour",
  "details.title": "Ajouter {name}",
  "details.title.s3": "Ajouter un fournisseur de stockage",
  "details.title.rest": "Ajouter votre serveur de sauvegarde",
  "field.name": "Nom",
  "field.name.hint": "Sauvegardes et Réglages affichent ce nom.",
  "field.provider": "Fournisseur",
  "field.endpoint": "Point d’accès",
  "field.endpoint.hint":
    "Indiqué dans les réglages du bucket chez votre fournisseur.",
  "field.bucket": "Bucket",
  "field.accessKey": "Clé d’accès",
  "field.secretKey": "Clé secrète",
  "field.secretKey.hint":
    "Gardée dans le coffre de votre pod, plus jamais affichée. Une clé qui peut lire, écrire et lister, mais pas supprimer, est la plus sûre.",
  "field.url": "Adresse du dépôt",
  "field.url.hint": "Par exemple https://backups.example.com:8000/pod",
  "field.username": "Nom d’utilisateur",
  "field.password": "Mot de passe",
  "field.password.hint":
    "Gardé dans le coffre de votre pod, plus jamais affiché.",
  "test.do": "Tester la connexion",
  "test.running": "Test de {name}…",
  "test.passed": "{name} fonctionne",
  "test.failed": "{name} n’a pas passé le test",
  "test.step.reach": "{name} est joignable",
  "test.step.write": "Un fichier de test a été écrit",
  "test.step.read": "Il a été relu",
  "test.step.delete": "Cette clé peut aussi supprimer",
  "test.step.reach.no": "Impossible de joindre {name}",
  "test.step.write.no": "Écriture impossible",
  "test.step.read.no": "Relecture impossible",
  "test.delete.title": "Cette clé peut supprimer des copies",
  "test.delete.body":
    "Si ce pod était un jour compromis, il pourrait effacer ses propres copies ici. Une clé sans suppression est plus sûre ; la règle de cycle de vie de votre fournisseur retire alors les anciennes copies. Vous pouvez continuer.",
  "test.failed.body":
    "Rien n’a été enregistré. Corrigez chez votre fournisseur ou dans les détails, puis testez à nouveau.",
  "test.copy": "Faire la première copie",
  "test.again": "Tester à nouveau",
  "test.error": "Le test n’a pas pu se lancer. Rien n’a été enregistré.",
  "copy.title": "{name} est ajouté",
  "copy.running":
    "La première copie est en cours. Les copies suivantes n’envoient que ce qui a changé.",
  "copy.done": "La première copie est faite.",
  "copy.failed":
    "La première copie a échoué : {detail}. Elle est retentée à la prochaine copie.",
  "copy.unknown":
    "Impossible de lire comment s’est passée la première copie. Sauvegardes le dira dès que possible.",
  "copy.open": "Ouvrir {name}",
  "copy.back": "Retour aux sauvegardes",
  "add.failed": "Impossible d’ajouter {name} : rien n’a été enregistré.",
  "add.copyFailed":
    "{name} est ajouté, mais la première copie n’a pas pu être demandée. Elle partira avec la prochaine copie.",
};

export const ADD_DESTINATION_CATALOGS = { en, fr };
