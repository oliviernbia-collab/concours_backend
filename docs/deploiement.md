# Exploitation : déploiement, sauvegardes, restauration, tests

Guide destiné à la personne qui installe et maintient la plateforme.

## 1. Variables d'environnement (`backend/.env`)

| Variable | Rôle |
|---|---|
| `NODE_ENV` | `production` en ligne : messages d'erreur génériques, CORS restreint, `db:init` interdit |
| `JWT_SECRET` | Secret de signature des sessions : long, aléatoire, jamais versionné |
| `DB_*` | Connexion MySQL (utilisez un compte dédié, pas `root`, en production) |
| `CORS_ORIGINS` | Domaines autorisés du site web, séparés par des virgules |
| `SUPERADMIN_*` | Compte super administrateur créé par `npm run superadmin` |
| `MYSQLDUMP_PATH`, `MYSQL_PATH` | Chemins des outils MySQL si ce ne sont pas ceux de XAMPP |
| `BACKUP_KEEP` | Nombre de sauvegardes conservées (14 par défaut) |
| `BACKUP_ENCRYPTION_KEY` | Phrase secrète de chiffrement des sauvegardes (AES-256-GCM), **obligatoire en production**. À conserver aussi hors du serveur : sans elle, les sauvegardes sont illisibles |

## 2. Mise en production (résumé)

1. Serveur avec Node.js 20+ et MySQL 8 (ou MariaDB 10.4+), **HTTPS obligatoire** (§8), par exemple Nginx en proxy inverse avec un certificat Let's Encrypt.
2. Backend : `npm ci --omit=dev`, `NODE_ENV=production`, lancement par un gestionnaire de processus (pm2, service systemd ou service Windows).
3. Web : `npm run build` dans `web/`, puis servir `web/dist/` (Nginx) avec `VITE_API_URL` pointant vers l'API publique.
4. Mobile : build via EAS (`npx eas-cli@latest build`), avec `EXPO_PUBLIC_API_URL` = URL HTTPS de l'API.
5. Avant l'ouverture : changer **tous** les mots de passe de démonstration ou repartir d'une base vide (`npm run db:init` sur l'environnement de préparation uniquement), puis `npm run superadmin`.

## 3. Faire évoluer la base sans perdre de données (migrations)

```bash
npm run migrate -- --status   # état des migrations
npm run migrate               # applique celles en attente (sauvegarde automatique avant, en production)
```

- Chaque évolution de la base est un fichier `database/migrations/NNN_description.sql`, appliqué une seule fois.
- **Ne jamais modifier une migration déjà appliquée** : en créer une nouvelle (numéro suivant).
- `npm run db:init` / `db:reset` **effacent** la base : réservés au développement (refusés en production).

## 3 bis. Sauvegardes (§8, §10 : RPO 24 h)

```bash
cd backend
npm run backup        # crée storage/backups/db_concours-AAAAMMJJ-HHMM.sql
```

- Avec `BACKUP_ENCRYPTION_KEY`, le fichier est chiffré (`.sql.enc`) et la version en clair supprimée aussitôt ; un fichier altéré est refusé à la restauration.
- Conserve les `BACKUP_KEEP` dernières sauvegardes de la base (rotation automatique).
- Les fichiers contiennent des **données personnelles** : le dossier `storage/` est exclu du versionnement. Copiez régulièrement les sauvegardes vers un stockage **chiffré, séparé du serveur**.

**Planification quotidienne (Windows)** : Planificateur de tâches, puis *Créer une tâche de base*, tous les jours à 2 h. Action : programme `cmd.exe`, arguments `/c cd /d C:\xampp\htdocs\concours\backend && npm run backup`.

**Planification quotidienne (Linux)**, dans la crontab :

```
0 2 * * * cd /srv/concours/backend && npm run backup >> /var/log/concours-backup.log 2>&1
```

## 4. Restauration (§10 : RTO 8 h)

```bash
npm run restore                                               # liste les sauvegardes disponibles
npm run restore -- storage/backups/db_concours-20261230-0200.sql --yes
```

Sans `--yes`, le script affiche ce qu'il ferait et s'arrête. **La restauration remplace entièrement la base.** Testez-la régulièrement sur un environnement de test (§16 : « restauration testée »).

## 5. Tests automatisés

```bash
cd backend
npm test
```

Les tests créent et utilisent une base **séparée**, `db_concours_test` : la base de démonstration ou de production n'est jamais touchée. Ils vérifient les critères d'acceptation : authentification et double authentification, verrouillage, contrôle des rôles, minuterie serveur, absence de fuite des bonnes réponses, soumission idempotente, temps majoré, réouverture encadrée, modifications partielles sans écrasement, copie corrigée, PDF, vérification des certificats, export CSV protégé.

## 5 bis. Intégration continue

Chaque dépôt contient un workflow GitHub Actions (`.github/workflows/`) exécuté à chaque envoi sur `main` :
backend = audit des dépendances + 24 tests sur MySQL ; web = audit + compilation ; mobile = linter.

## 6. Liste de contrôle sécurité avant lancement (§8, §16)

- [ ] HTTPS actif, `NODE_ENV=production`, `CORS_ORIGINS` limité au domaine officiel
- [ ] `JWT_SECRET` régénéré ; base de production créée **sans** `db:seed` (refusé en production) ; super administrateur au mot de passe robuste (refusé sinon)
- [ ] `BACKUP_ENCRYPTION_KEY` défini et conservé en lieu sûr
- [ ] Double authentification activée pour l'administration, l'organisation, la pédagogie et les correcteurs
- [ ] Compte MySQL dédié avec droits limités à la base
- [ ] Sauvegarde quotidienne planifiée et une restauration testée
- [ ] `npm audit` sans vulnérabilité critique (backend, web, mobile)
- [ ] Validation juridique (ARTCI, données de mineurs) effectuée
