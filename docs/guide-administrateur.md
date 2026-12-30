# Guide de l'administration et du comité d'organisation

Ce guide décrit le déroulement d'une édition, étape par étape, et les outils de contrôle.

## 0. Sécurité des comptes

- Chaque personne a un **compte nominatif** : *Utilisateurs & rôles* (administrateur), **jamais de compte partagé**.
- Activez la **double authentification** : *Mon profil & sécurité*, puis *Activer la double authentification*. Scannez le QR code avec Google Authenticator ou Microsoft Authenticator. Elle est fortement recommandée pour l'administration, l'organisation, la pédagogie et les correcteurs.
- Un collègue a perdu son téléphone ? Dans *Utilisateurs & rôles*, utilisez le bouton cadenas pour réinitialiser sa double authentification.
- Départ d'un membre : *Suspendre* son compte, ce qui révoque immédiatement ses sessions.

## 1. Préparer l'édition

1. **Éditions & calendrier** : dates, seuil de qualification, nombre de finalistes, délai de réclamation, règlement versionné, étapes affichées sur le site.
2. **Banque de questions** (pédagogie) : créer les questions, puis les **valider**. Seules les questions validées entrent dans un sujet. Toute modification d'une question validée crée une nouvelle version, à revalider.
3. **Épreuves** : créer chaque épreuve (matière, niveau, série, fenêtre horaire, durée), composer le sujet par **tirage aléatoire équilibré** ou manuellement, puis **Publier**. Les candidats concernés sont notifiés.
4. Préparer une **épreuve de réserve** en brouillon en cas de fuite de sujet.

## 2. Inscriptions

- **Établissements** : valider, rejeter (motif obligatoire) ou suspendre les dossiers.
- **Candidats** : vérifier en lot. Un candidat sans autorisation parentale ne peut pas être validé.

## 3. Pendant les qualifications

- Le tableau de bord affiche les copies **en direct** et les incidents.
- **Incidents** : pour un incident justifié lié à une copie, utilisez **Autoriser une reprise**. La copie est rouverte pour la durée choisie, les réponses sont conservées, le candidat est notifié et l'action est journalisée (2 reprises maximum par copie, impossible après publication des résultats).

## 4. Correction et contrôle

1. **Correction des copies** (correcteurs, pédagogie) : copies anonymisées, 1re correction, double correction à l'aveugle, arbitrage si l'écart dépasse 25 % du barème.
2. **Question annulée** : sur l'épreuve, **Neutraliser** la question. Toutes les copies sont recalculées de la même façon.
3. **Analyse des anomalies**, avant de publier : copies très rapides et très bien notées, mauvaises réponses identiques, adresse IP partagée entre établissements, reconnexions répétées. Ce sont des **indices**, pas des preuves : toute sanction doit être motivée.

## 5. Publication et réclamations

1. **Résultats & publication** : publier les résultats **provisoires**, ce qui ouvre la période de réclamation.
2. **Réclamations** : la pédagogie ou le jury rend une décision motivée. Une note modifiée est historisée (avant et après).
3. Publier les résultats **définitifs** : les notes sont alors verrouillées et les candidats accèdent à leur copie corrigée.
4. **Classements** : calculer puis publier le classement national (et régional). L'onglet *Classement des établissements* présente la moyenne par établissement, avec 3 participants minimum.

## 6. Finale et récompenses

1. **Finale** : créer les centres et les sessions, puis **Générer les convocations** à partir du classement publié. Les candidats téléchargent leur convocation PDF.
2. Le surveillant pointe la présence (voir le guide du surveillant). Le jury saisit les notes et le **procès-verbal**, puis clôture.
3. **Certificats** : générer en lot pour une épreuve aux résultats définitifs. **Récompenses** : attribuer et marquer la remise.

## 7. Pilotage

- **Exports** CSV journalisés, **Journal d'audit** (administrateur), **Avis & satisfaction**, **Notifications & diffusion**, **Contenus du site** (actualités, FAQ).
- Sauvegardes et restauration : voir `docs/deploiement.md`.
