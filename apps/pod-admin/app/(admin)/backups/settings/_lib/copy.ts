/**
 * Backup settings' words (`/backups/settings`, ui-design 86437b76 variant B)
 * as catalogs (`@synap-core/types/i18n`): English is the source and the type.
 * DRAFT French ("vous"), awaiting the founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  title: "Backup settings",
  description: "What is copied, where, how often and for how long.",
  trail: "Backups",
  "read.failed": "Couldn’t read your backup settings.",
  retry: "Try again",
  "scope.database": "Database",
  "scope.files": "Files",
  "scope.config": "Settings and secrets",
  "scope.switch": "Copy {scope}",
  "config.always": "Always",
  "config.hint":
    "Copied with the database, to the same places. A pod cannot be rebuilt without them.",
  "often.label": "How often",
  "often.15": "Every 15 minutes",
  "often.60": "Every hour",
  "often.360": "Every 6 hours",
  "often.1440": "Once a day",
  "often.withDatabase": "With each database copy",
  "where.label": "Where",
  "where.server": "This server",
  "where.synap": "Synap’s vault",
  "where.repository": "Your backup repository",
  "where.remove": "Stop copying to {place}",
  "where.add": "+ Add",
  "where.none":
    "This server has not said yet where it can copy to. Copies stay on this server until it does.",
  "where.addOffsite": "Add a copy off this machine",
  "off.hint": "Not copied.",
  "keep.title": "How long copies are kept",
  "keep.body":
    "1 latest, 2 hourly, 2 daily, 2 weekly, 2 monthly · your own “Back up now” copies: last 3",
  "keep.hint": "A copy is only removed when a newer complete one exists.",
  "drill.title": "Restore tests",
  "drill.body":
    "{days, plural, =7 {Every week} other {Every # days}}: the database and 20 sample files from each place.",
  "drill.change": "Change",
  "drill.sheet": "How often is each place restore-tested?",
  "drill.7": "Every week",
  "drill.14": "Every 2 weeks",
  "drill.30": "Every 30 days",
  "drill.cancel": "Cancel",
  "quiet.title": "Quiet hours",
  "quiet.body": "Restore tests and clean-ups run when the pod is least busy.",
  saving: "Saving…",
  "save.failed.title": "Couldn’t save: the change was not applied",
  "save.failed.body": "Your settings are as they were.",
  "confirm.backups_off.title": "Stop copying everything?",
  "confirm.backups_off.body":
    "From now on, nothing is copied: not your database, and not your files, which go with it. Copies already made stay until they age out.",
  "confirm.backups_off.act": "Stop copying",
  "confirm.database_off.title": "Stop copying your database?",
  "confirm.database_off.body":
    "From now on, nothing is copied: not your database, and not your files, which go with it. Copies already made stay until they age out.",
  "confirm.database_off.act": "Stop copying the database",
  "confirm.files_off.title": "Stop copying your files?",
  "confirm.files_off.body":
    "From now on, your files are not copied anywhere. Photos, documents and recordings you add will exist only on this server. Copies already made stay until they age out.",
  "confirm.files_off.act": "Stop copying files",
  "confirm.database_last_offsite_removed.title":
    "Keep database copies on this server only?",
  "confirm.database_last_offsite_removed.body":
    "Your database will be copied to this server’s disk only, and your files with it. If this server is lost, so are its copies. Copies already made stay until they age out.",
  "confirm.database_last_offsite_removed.act": "Keep copies here only",
  "confirm.files_last_offsite_removed.title":
    "Stop copying your files off this server?",
  "confirm.files_last_offsite_removed.body":
    "Your files will exist only on this server. If it is lost, so are they. Copies already made stay until they age out.",
  "confirm.files_last_offsite_removed.act":
    "Stop copying files off this server",
  "confirm.undo": "You can turn it back on at any time.",
  "confirm.keep": "Keep copying",
  "confirm.reauth.title": "Sign in again to confirm",
  "confirm.reauth.body":
    "Turning a copy off needs a sign-in from the last 15 minutes. After it, the change applies at once.",
  "confirm.reauth.act": "Sign in and confirm",
  "error.UNKNOWN_DESTINATION":
    "That place is no longer one this server can copy to. Reload the page.",
  "error.FILES_NEED_DATABASE":
    "Files are copied with each database copy: turn the database on first.",
  "error.HOST_WRITE_FAILED":
    "The pod could not hand the plan to the backup service.",
  "error.STORE_WRITE_FAILED": "The pod could not save the plan.",
  "error.BASE_UNREADABLE":
    "The pod could not read where this server can copy to.",
} as const;

export const fr: Catalog<typeof en> = {
  title: "Réglages des sauvegardes",
  description:
    "Ce qui est copié, où, à quelle fréquence et pour combien de temps.",
  trail: "Sauvegardes",
  "read.failed": "Impossible de lire vos réglages de sauvegarde.",
  retry: "Réessayer",
  "scope.database": "Base de données",
  "scope.files": "Fichiers",
  "scope.config": "Réglages et secrets",
  "scope.switch": "Copier : {scope}",
  "config.always": "Toujours",
  "config.hint":
    "Copiés avec la base de données, aux mêmes endroits. Un pod ne peut pas être reconstruit sans eux.",
  "often.label": "Fréquence",
  "often.15": "Toutes les 15 minutes",
  "often.60": "Toutes les heures",
  "often.360": "Toutes les 6 heures",
  "often.1440": "Une fois par jour",
  "often.withDatabase": "Avec chaque copie de la base",
  "where.label": "Où",
  "where.server": "Ce serveur",
  "where.synap": "Le coffre de Synap",
  "where.repository": "Votre dépôt de sauvegarde",
  "where.remove": "Ne plus copier vers {place}",
  "where.add": "+ Ajouter",
  "where.none":
    "Ce serveur n’a pas encore dit où il peut copier. Les copies restent sur ce serveur en attendant.",
  "where.addOffsite": "Ajouter une copie hors de cette machine",
  "off.hint": "Pas copié.",
  "keep.title": "Combien de temps les copies sont gardées",
  "keep.body":
    "1 récente, 2 horaires, 2 quotidiennes, 2 hebdomadaires, 2 mensuelles · vos copies « Sauvegarder maintenant » : les 3 dernières",
  "keep.hint":
    "Une copie n’est retirée que lorsqu’une copie complète plus récente existe.",
  "drill.title": "Tests de restauration",
  "drill.body":
    "{days, plural, =7 {Chaque semaine} other {Tous les # jours}} : la base de données et 20 fichiers pris au hasard, à chaque endroit.",
  "drill.change": "Modifier",
  "drill.sheet": "À quelle fréquence chaque endroit est-il testé ?",
  "drill.7": "Chaque semaine",
  "drill.14": "Toutes les 2 semaines",
  "drill.30": "Tous les 30 jours",
  "drill.cancel": "Annuler",
  "quiet.title": "Heures creuses",
  "quiet.body":
    "Les tests de restauration et les nettoyages ont lieu quand le pod est le moins occupé.",
  saving: "Enregistrement…",
  "save.failed.title":
    "Enregistrement impossible : la modification n’a pas été appliquée",
  "save.failed.body": "Vos réglages sont restés tels quels.",
  "confirm.backups_off.title": "Ne plus rien copier ?",
  "confirm.backups_off.body":
    "Désormais, rien n’est copié : ni votre base de données, ni vos fichiers, qui vont avec. Les copies déjà faites restent jusqu’à leur expiration.",
  "confirm.backups_off.act": "Ne plus copier",
  "confirm.database_off.title": "Ne plus copier votre base de données ?",
  "confirm.database_off.body":
    "Désormais, rien n’est copié : ni votre base de données, ni vos fichiers, qui vont avec. Les copies déjà faites restent jusqu’à leur expiration.",
  "confirm.database_off.act": "Ne plus copier la base",
  "confirm.files_off.title": "Ne plus copier vos fichiers ?",
  "confirm.files_off.body":
    "Désormais, vos fichiers ne sont copiés nulle part. Les photos, documents et enregistrements que vous ajoutez n’existeront que sur ce serveur. Les copies déjà faites restent jusqu’à leur expiration.",
  "confirm.files_off.act": "Ne plus copier les fichiers",
  "confirm.database_last_offsite_removed.title":
    "Garder les copies de la base sur ce serveur seulement ?",
  "confirm.database_last_offsite_removed.body":
    "Votre base de données ne sera copiée que sur le disque de ce serveur, avec vos fichiers. Si ce serveur est perdu, ses copies le sont aussi. Les copies déjà faites restent jusqu’à leur expiration.",
  "confirm.database_last_offsite_removed.act":
    "Garder les copies ici seulement",
  "confirm.files_last_offsite_removed.title":
    "Ne plus copier vos fichiers hors de ce serveur ?",
  "confirm.files_last_offsite_removed.body":
    "Vos fichiers n’existeront que sur ce serveur. S’il est perdu, ils le sont aussi. Les copies déjà faites restent jusqu’à leur expiration.",
  "confirm.files_last_offsite_removed.act":
    "Ne plus copier les fichiers hors de ce serveur",
  "confirm.undo": "Vous pouvez le réactiver à tout moment.",
  "confirm.keep": "Continuer à copier",
  "confirm.reauth.title": "Reconnectez-vous pour confirmer",
  "confirm.reauth.body":
    "Arrêter une copie demande une connexion de moins de 15 minutes. Ensuite, la modification s’applique tout de suite.",
  "confirm.reauth.act": "Se reconnecter et confirmer",
  "error.UNKNOWN_DESTINATION":
    "Cet endroit n’est plus un endroit où ce serveur peut copier. Rechargez la page.",
  "error.FILES_NEED_DATABASE":
    "Les fichiers sont copiés avec chaque copie de la base : activez d’abord la base de données.",
  "error.HOST_WRITE_FAILED":
    "Le pod n’a pas pu transmettre le plan au service de sauvegarde.",
  "error.STORE_WRITE_FAILED": "Le pod n’a pas pu enregistrer le plan.",
  "error.BASE_UNREADABLE": "Le pod n’a pas pu lire où ce serveur peut copier.",
};

export const BACKUP_SETTINGS_CATALOGS = { en, fr };
