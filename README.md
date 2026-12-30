# Concours Interscolaire d'Excellence — Côte d'Ivoire

Plateforme nationale du concours (3e et Terminale · Français, Anglais, Mathématiques, Physique-Chimie),
réalisée d'après le cahier des charges v1.0 et la maquette `design.jpg`.

| Dossier | Technologie | Rôle |
|---|---|---|
| `backend/` | Node.js + Express 5, MySQL (mysql2) | API REST versionnée `/api/v1` |
| `web/` | React 19 + Vite 8 | Site public + espaces de tous les rôles |
| `mobile/` | React Native 0.88 + Expo SDK 58 (Expo Router) | Application candidats et établissements |
| MySQL | base `db_concours` | Schéma : `backend/database/schema.sql` |

Logo officiel : `logo.jpg` (copié dans `web/public/images`, `mobile/assets/images` et `backend/assets` pour les certificats PDF).
Icônes : Font Awesome (web : `@fortawesome/*` ; mobile : `@expo/vector-icons/FontAwesome6`).
Polices : **Plus Jakarta Sans** (titres) et **Inter** (texte), via Google Fonts sur le web et `@expo-google-fonts` sur mobile.

---

## 1. Prérequis

- Node.js 20+ (testé avec Node 24)
- XAMPP avec **MySQL démarré** (MariaDB 10.4+ ou MySQL 8)
- Pour le mobile : l'application **Expo Go** sur le téléphone, ou un émulateur Android

## 2. Base de données + API

```bash
cd backend
npm install
cp .env.example .env        # puis renseigner JWT_SECRET (voir la commande dans le fichier)
npm run db:reset            # crée db_concours ET charge les données de démonstration
npm run dev                 # API sur http://localhost:4000/api/v1 (ou : nodemon)
```

- Une seule instance à la fois : si le port 4000 est déjà pris, l'API l'indique et s'arrête (fermez l'autre terminal).
- `npm test` : tests d'acceptation automatisés (24 tests) sur une base séparée `db_concours_test` — la base de démonstration n'est jamais touchée
- `npm run backup` / `npm run restore` : sauvegarde datée dans `storage/backups/` et restauration (voir `docs/deploiement.md`)
- `npm run db:init` : recrée uniquement le schéma (base vide)
- `npm run db:seed` : charge les données de démo dans une base vide
- Documentation OpenAPI : `GET http://localhost:4000/api/v1/docs`

Les dates de démonstration sont **relatives au jour du peuplement** : relancez `npm run db:reset` pour retrouver
des épreuves ouvertes, des résultats provisoires en période de réclamation, etc.

## 3. Application web

```bash
cd web
npm install
npm run dev                 # http://localhost:5173
```

L'URL de l'API se règle dans `web/.env` (`VITE_API_URL`).

## 4. Application mobile

```bash
cd mobile
npm install
npx expo start              # scanner le QR code avec Expo Go
```

L'application déduit l'adresse de l'API de la machine qui exécute `expo start` (port 4000).
Le téléphone doit donc être **sur le même réseau Wi-Fi** que le PC, et le pare-feu Windows doit autoriser le port 4000.
Pour forcer une autre adresse : `EXPO_PUBLIC_API_URL=http://192.168.x.x:4000/api/v1 npx expo start`.

L'application mobile est réservée aux **candidats** et aux **responsables d'établissement** (cahier des charges §6.1).
Les autres rôles utilisent le site web.

## 5. Compte super administrateur

Le compte super administrateur (rôle « admin », tous les droits) est défini dans `backend/.env`
(`SUPERADMIN_EMAIL`, `SUPERADMIN_PASSWORD`, `SUPERADMIN_FIRST_NAME`, `SUPERADMIN_LAST_NAME`) et non dans le code.
Il est créé automatiquement par `npm run db:reset`, ou à tout moment avec :

```bash
cd backend
npm run superadmin   # crée le compte, ou réinitialise son mot de passe et le déverrouille
```

## 6. Comptes de démonstration

| Rôle | Identifiant | Mot de passe |
|---|---|---|
| Administrateur général | admin@concours.ci | Admin@2027 |
| Comité d'organisation | organisation@concours.ci | Orga@2027 |
| Responsable pédagogique | pedagogie@concours.ci | Pedago@2027 |
| Correcteurs / jury | correcteur1@concours.ci, correcteur2@concours.ci | Jury@2027 |
| Surveillant de centre | surveillant@concours.ci | Surveil@2027 |
| Partenaire / sponsor | sponsor@concours.ci | Sponsor@2027 |
| Responsable d'établissement | etablissement@concours.ci | Ecole@2027 |
| Candidat 3e (qualifiée pour la finale) | candidat@concours.ci ou n° 27300001 | Candidat@2027 |
| Candidat Terminale C | candidat.tle@concours.ci ou n° 27T00002 | Candidat@2027 |

Tous les candidats de démonstration utilisent le mot de passe `Candidat@2027` et se connectent avec leur n° de candidat.

## 7. Scénario de démonstration couvert par les données

| Épreuve | État |
|---|---|
| Mathématiques 3e | Résultats **définitifs**, classements national et régionaux publiés, finalistes convoqués, certificats générés |
| Français 3e | Résultats **provisoires** publiés, période de réclamation ouverte (2 réclamations en attente) |
| Mathématiques Terminale | Copies soumises, **correction des réponses rédigées en cours** |
| Physique-Chimie Terminale | Corrigée, **prête à être publiée** |
| Anglais / Physique-Chimie 3e, Français / Anglais Terminale | **Ouvertes** : les candidats de démo peuvent composer |
| Sujet de réserve Mathématiques Terminale | Brouillon (plan de rotation en cas de fuite) |

## 8. Couverture du cahier des charges

| Module | Où |
|---|---|
| M01 Site public | web : accueil, règlement, calendrier, actualités, FAQ, partenaires, palmarès, vérification de certificat |
| M02 Établissements | inscription publique, validation / rejet motivé / suspension, historique |
| M03 Candidats | inscription par l'établissement, n° unique, série en Terminale, autorisation parentale, vérification en lot |
| M04 Sessions | éditions, phases, seuils, nombre de finalistes, délai de réclamation, calendrier, règlement versionné |
| M05 Banque de questions | QCM / rédigées, chapitre, compétence, difficulté, barème, versionnement, validation, accès journalisés |
| M06 Épreuves | tirage aléatoire équilibré, ordre mélangé, **minuterie serveur**, sauvegarde continue, reprise après coupure, soumission idempotente, soumission automatique |
| M07 Correction | QCM automatiques, copies anonymisées, double correction, arbitrage (écart > 25 %), verrouillage |
| M08 Classements | instantanés versionnés, national / régional, règle de départage documentée, publication contrôlée |
| M09 Réclamations | délai, décision motivée, note avant / après historisée |
| M10 Finale | centres, sessions, convocations, feuille de présence, vérification d'identité, incidents, notes, procès-verbal |
| M11 Récompenses | prix et suivi de remise, certificats PDF à référence vérifiable |
| M12 Partenaires | fiches, engagements, visibilité, logos (OliTech, Association des Étudiants d’Assoumoukro — AEA), rapport **agrégé** sans donnée individuelle |
| Sécurité renforcée (§8) | double authentification TOTP (QR code), verrouillage, sessions révocables |
| Équité (§5.3, §13) | temps majoré, ordre des questions ET des choix mélangé par candidat, réouverture encadrée après incident, analyse des anomalies |
| Avis / feedbacks | dépôt d'un avis (note 1-5 + message) sur le site et l'application, modération par l'organisation, témoignages sur l'accueil, indicateurs de satisfaction (§14) |
| M13 Notifications | in-app (diffusion par rôle / niveau ; e-mail et SMS prévus via la colonne `channel`) |
| M14 Pilotage | tableaux de bord par rôle, exports CSV journalisés, journal d'audit, incidents |

Sécurité (§8) : bcrypt, JWT révocables (`token_version`), verrouillage après 5 échecs, limitation de débit, Helmet,
validation Zod côté serveur, requêtes paramétrées, contrôle des rôles sur chaque route, clés de correction jamais
renvoyées aux candidats, protection des exports CSV contre l'injection de formules.

## 9. Repères dans le code

Chaque fichier commence par un commentaire en français qui décrit son rôle, et chaque bloc
(route de l'API, composant, fonction, section d'écran) est précédé d'un commentaire explicatif.
Assistance affichée sur le site et l'application : **05 54 18 33 78** (modifiable dans
`web/src/utils/contact.js` et `mobile/src/lib/contact.js`).

## 10. Guides utilisateurs (`docs/`)

| Guide | Pour qui |
|---|---|
| [guide-candidat.md](docs/guide-candidat.md) | Élèves candidats |
| [guide-etablissement.md](docs/guide-etablissement.md) | Responsables d'établissement |
| [guide-surveillant.md](docs/guide-surveillant.md) | Surveillants de centre |
| [guide-administrateur.md](docs/guide-administrateur.md) | Administration, comité d'organisation, pédagogie |
| [deploiement.md](docs/deploiement.md) | Exploitation : déploiement, sauvegardes, restauration, tests, sécurité |

## 11. Reste à faire avant une mise en production

- HTTPS, hébergement, sauvegardes chiffrées et procédure de restauration (§8, §10)
- Envoi effectif des e-mails / SMS (file asynchrone) et stockage privé des pièces justificatives
- Validation juridique (ARTCI, données de mineurs) et contenus pédagogiques réels
- Tests de charge, tests de sécurité et build mobile via EAS (`npx eas-cli@latest build`)
