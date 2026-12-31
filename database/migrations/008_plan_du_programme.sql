-- Migration 008 : plan du programme (chapitres attendus par matière, niveau et série de Terminale)
-- PROPOSITION établie à partir des programmes ivoiriens connus, à valider et compléter par le comité pédagogique
-- (modifiable depuis « Banque de questions → Couverture du programme »).
-- Objectif par chapitre : 6 questions validées (2 faciles, 2 moyennes, 2 difficiles) pour permettre des variantes de sujets.

CREATE TABLE curriculum_chapters (
  id           INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  subject_id   INT UNSIGNED NOT NULL,
  level_id     INT UNSIGNED NOT NULL,
  series_id    INT UNSIGNED NULL,                 -- NULL = toutes les séries du niveau
  chapter      VARCHAR(120) NOT NULL,             -- doit correspondre au champ « chapitre » des questions
  position     SMALLINT UNSIGNED NOT NULL DEFAULT 1,
  target_questions SMALLINT UNSIGNED NOT NULL DEFAULT 6,
  validated    TINYINT(1) NOT NULL DEFAULT 0,     -- 1 = chapitre confirmé par le comité pédagogique
  UNIQUE KEY uq_chapter (subject_id, level_id, series_id, chapter),
  FOREIGN KEY (subject_id) REFERENCES subjects(id),
  FOREIGN KEY (level_id)   REFERENCES levels(id),
  FOREIGN KEY (series_id)  REFERENCES series(id)
) ENGINE=InnoDB;

INSERT IGNORE INTO curriculum_chapters (subject_id, level_id, series_id, chapter, position)
SELECT su.id, lv.id, se.id, v.chapter, v.position FROM (
  SELECT 'FR' AS s, '3E' AS l, NULL AS se, 'Grammaire' AS chapter, 1 AS position
  UNION ALL SELECT 'FR' AS s, '3E' AS l, NULL AS se, 'Conjugaison' AS chapter, 2 AS position
  UNION ALL SELECT 'FR' AS s, '3E' AS l, NULL AS se, 'Orthographe' AS chapter, 3 AS position
  UNION ALL SELECT 'FR' AS s, '3E' AS l, NULL AS se, 'Vocabulaire' AS chapter, 4 AS position
  UNION ALL SELECT 'FR' AS s, '3E' AS l, NULL AS se, 'Figures de style' AS chapter, 5 AS position
  UNION ALL SELECT 'FR' AS s, '3E' AS l, NULL AS se, 'Compréhension de texte' AS chapter, 6 AS position
  UNION ALL SELECT 'FR' AS s, '3E' AS l, NULL AS se, 'Littérature' AS chapter, 7 AS position
  UNION ALL SELECT 'FR' AS s, '3E' AS l, NULL AS se, 'Expression écrite' AS chapter, 8 AS position
  UNION ALL SELECT 'EN' AS s, '3E' AS l, NULL AS se, 'Reading comprehension' AS chapter, 1 AS position
  UNION ALL SELECT 'EN' AS s, '3E' AS l, NULL AS se, 'Grammar' AS chapter, 2 AS position
  UNION ALL SELECT 'EN' AS s, '3E' AS l, NULL AS se, 'Vocabulary' AS chapter, 3 AS position
  UNION ALL SELECT 'EN' AS s, '3E' AS l, NULL AS se, 'Language functions' AS chapter, 4 AS position
  UNION ALL SELECT 'EN' AS s, '3E' AS l, NULL AS se, 'Writing' AS chapter, 5 AS position
  UNION ALL SELECT 'MATH' AS s, '3E' AS l, NULL AS se, 'Calcul numérique' AS chapter, 1 AS position
  UNION ALL SELECT 'MATH' AS s, '3E' AS l, NULL AS se, 'Puissances' AS chapter, 2 AS position
  UNION ALL SELECT 'MATH' AS s, '3E' AS l, NULL AS se, 'Racines carrées' AS chapter, 3 AS position
  UNION ALL SELECT 'MATH' AS s, '3E' AS l, NULL AS se, 'Calcul littéral' AS chapter, 4 AS position
  UNION ALL SELECT 'MATH' AS s, '3E' AS l, NULL AS se, 'Équations' AS chapter, 5 AS position
  UNION ALL SELECT 'MATH' AS s, '3E' AS l, NULL AS se, 'Inéquations' AS chapter, 6 AS position
  UNION ALL SELECT 'MATH' AS s, '3E' AS l, NULL AS se, 'Systèmes' AS chapter, 7 AS position
  UNION ALL SELECT 'MATH' AS s, '3E' AS l, NULL AS se, 'Fonctions affines' AS chapter, 8 AS position
  UNION ALL SELECT 'MATH' AS s, '3E' AS l, NULL AS se, 'Statistiques' AS chapter, 9 AS position
  UNION ALL SELECT 'MATH' AS s, '3E' AS l, NULL AS se, 'Théorème de Thalès' AS chapter, 10 AS position
  UNION ALL SELECT 'MATH' AS s, '3E' AS l, NULL AS se, 'Théorème de Pythagore' AS chapter, 11 AS position
  UNION ALL SELECT 'MATH' AS s, '3E' AS l, NULL AS se, 'Trigonométrie' AS chapter, 12 AS position
  UNION ALL SELECT 'MATH' AS s, '3E' AS l, NULL AS se, 'Vecteurs' AS chapter, 13 AS position
  UNION ALL SELECT 'MATH' AS s, '3E' AS l, NULL AS se, 'Angles inscrits' AS chapter, 14 AS position
  UNION ALL SELECT 'MATH' AS s, '3E' AS l, NULL AS se, 'Géométrie dans l’espace' AS chapter, 15 AS position
  UNION ALL SELECT 'MATH' AS s, '3E' AS l, NULL AS se, 'Problème' AS chapter, 16 AS position
  UNION ALL SELECT 'PC' AS s, '3E' AS l, NULL AS se, 'Mécanique' AS chapter, 1 AS position
  UNION ALL SELECT 'PC' AS s, '3E' AS l, NULL AS se, 'Électricité' AS chapter, 2 AS position
  UNION ALL SELECT 'PC' AS s, '3E' AS l, NULL AS se, 'Optique' AS chapter, 3 AS position
  UNION ALL SELECT 'PC' AS s, '3E' AS l, NULL AS se, 'Chimie' AS chapter, 4 AS position
  UNION ALL SELECT 'FR' AS s, 'TLE' AS l, NULL AS se, 'Méthodologie' AS chapter, 1 AS position
  UNION ALL SELECT 'FR' AS s, 'TLE' AS l, NULL AS se, 'Résumé' AS chapter, 2 AS position
  UNION ALL SELECT 'FR' AS s, 'TLE' AS l, NULL AS se, 'Commentaire de texte' AS chapter, 3 AS position
  UNION ALL SELECT 'FR' AS s, 'TLE' AS l, NULL AS se, 'Dissertation' AS chapter, 4 AS position
  UNION ALL SELECT 'FR' AS s, 'TLE' AS l, NULL AS se, 'Argumentation' AS chapter, 5 AS position
  UNION ALL SELECT 'FR' AS s, 'TLE' AS l, NULL AS se, 'Figures de style' AS chapter, 6 AS position
  UNION ALL SELECT 'FR' AS s, 'TLE' AS l, NULL AS se, 'Mouvements littéraires' AS chapter, 7 AS position
  UNION ALL SELECT 'FR' AS s, 'TLE' AS l, NULL AS se, 'Littérature' AS chapter, 8 AS position
  UNION ALL SELECT 'FR' AS s, 'TLE' AS l, NULL AS se, 'Littérature africaine' AS chapter, 9 AS position
  UNION ALL SELECT 'FR' AS s, 'TLE' AS l, NULL AS se, 'Poésie' AS chapter, 10 AS position
  UNION ALL SELECT 'FR' AS s, 'TLE' AS l, NULL AS se, 'Roman' AS chapter, 11 AS position
  UNION ALL SELECT 'FR' AS s, 'TLE' AS l, NULL AS se, 'Théâtre' AS chapter, 12 AS position
  UNION ALL SELECT 'EN' AS s, 'TLE' AS l, NULL AS se, 'Reading comprehension' AS chapter, 1 AS position
  UNION ALL SELECT 'EN' AS s, 'TLE' AS l, NULL AS se, 'Grammar' AS chapter, 2 AS position
  UNION ALL SELECT 'EN' AS s, 'TLE' AS l, NULL AS se, 'Vocabulary' AS chapter, 3 AS position
  UNION ALL SELECT 'EN' AS s, 'TLE' AS l, NULL AS se, 'Language functions' AS chapter, 4 AS position
  UNION ALL SELECT 'EN' AS s, 'TLE' AS l, NULL AS se, 'Essay' AS chapter, 5 AS position
  UNION ALL SELECT 'MATH' AS s, 'TLE' AS l, 'C' AS se, 'Limites' AS chapter, 1 AS position
  UNION ALL SELECT 'MATH' AS s, 'TLE' AS l, 'C' AS se, 'Dérivation' AS chapter, 2 AS position
  UNION ALL SELECT 'MATH' AS s, 'TLE' AS l, 'C' AS se, 'Étude de fonction' AS chapter, 3 AS position
  UNION ALL SELECT 'MATH' AS s, 'TLE' AS l, 'C' AS se, 'Logarithme' AS chapter, 4 AS position
  UNION ALL SELECT 'MATH' AS s, 'TLE' AS l, 'C' AS se, 'Exponentielle' AS chapter, 5 AS position
  UNION ALL SELECT 'MATH' AS s, 'TLE' AS l, 'C' AS se, 'Suites' AS chapter, 6 AS position
  UNION ALL SELECT 'MATH' AS s, 'TLE' AS l, 'C' AS se, 'Intégration' AS chapter, 7 AS position
  UNION ALL SELECT 'MATH' AS s, 'TLE' AS l, 'C' AS se, 'Équations différentielles' AS chapter, 8 AS position
  UNION ALL SELECT 'MATH' AS s, 'TLE' AS l, 'C' AS se, 'Nombres complexes' AS chapter, 9 AS position
  UNION ALL SELECT 'MATH' AS s, 'TLE' AS l, 'C' AS se, 'Probabilités' AS chapter, 10 AS position
  UNION ALL SELECT 'MATH' AS s, 'TLE' AS l, 'C' AS se, 'Arithmétique' AS chapter, 11 AS position
  UNION ALL SELECT 'MATH' AS s, 'TLE' AS l, 'C' AS se, 'Géométrie dans l’espace' AS chapter, 12 AS position
  UNION ALL SELECT 'MATH' AS s, 'TLE' AS l, 'D' AS se, 'Limites' AS chapter, 1 AS position
  UNION ALL SELECT 'MATH' AS s, 'TLE' AS l, 'D' AS se, 'Dérivation' AS chapter, 2 AS position
  UNION ALL SELECT 'MATH' AS s, 'TLE' AS l, 'D' AS se, 'Étude de fonction' AS chapter, 3 AS position
  UNION ALL SELECT 'MATH' AS s, 'TLE' AS l, 'D' AS se, 'Logarithme' AS chapter, 4 AS position
  UNION ALL SELECT 'MATH' AS s, 'TLE' AS l, 'D' AS se, 'Exponentielle' AS chapter, 5 AS position
  UNION ALL SELECT 'MATH' AS s, 'TLE' AS l, 'D' AS se, 'Suites' AS chapter, 6 AS position
  UNION ALL SELECT 'MATH' AS s, 'TLE' AS l, 'D' AS se, 'Intégration' AS chapter, 7 AS position
  UNION ALL SELECT 'MATH' AS s, 'TLE' AS l, 'D' AS se, 'Équations différentielles' AS chapter, 8 AS position
  UNION ALL SELECT 'MATH' AS s, 'TLE' AS l, 'D' AS se, 'Nombres complexes' AS chapter, 9 AS position
  UNION ALL SELECT 'MATH' AS s, 'TLE' AS l, 'D' AS se, 'Probabilités' AS chapter, 10 AS position
  UNION ALL SELECT 'MATH' AS s, 'TLE' AS l, 'D' AS se, 'Statistiques' AS chapter, 11 AS position
  UNION ALL SELECT 'MATH' AS s, 'TLE' AS l, 'A' AS se, 'Étude de fonction' AS chapter, 1 AS position
  UNION ALL SELECT 'MATH' AS s, 'TLE' AS l, 'A' AS se, 'Logarithme' AS chapter, 2 AS position
  UNION ALL SELECT 'MATH' AS s, 'TLE' AS l, 'A' AS se, 'Suites' AS chapter, 3 AS position
  UNION ALL SELECT 'MATH' AS s, 'TLE' AS l, 'A' AS se, 'Statistiques' AS chapter, 4 AS position
  UNION ALL SELECT 'MATH' AS s, 'TLE' AS l, 'A' AS se, 'Probabilités' AS chapter, 5 AS position
  UNION ALL SELECT 'PC' AS s, 'TLE' AS l, 'C' AS se, 'Mécanique' AS chapter, 1 AS position
  UNION ALL SELECT 'PC' AS s, 'TLE' AS l, 'C' AS se, 'Oscillations' AS chapter, 2 AS position
  UNION ALL SELECT 'PC' AS s, 'TLE' AS l, 'C' AS se, 'Électricité' AS chapter, 3 AS position
  UNION ALL SELECT 'PC' AS s, 'TLE' AS l, 'C' AS se, 'Électromagnétisme' AS chapter, 4 AS position
  UNION ALL SELECT 'PC' AS s, 'TLE' AS l, 'C' AS se, 'Radioactivité' AS chapter, 5 AS position
  UNION ALL SELECT 'PC' AS s, 'TLE' AS l, 'C' AS se, 'Chimie' AS chapter, 6 AS position
  UNION ALL SELECT 'PC' AS s, 'TLE' AS l, 'C' AS se, 'Chimie organique' AS chapter, 7 AS position
  UNION ALL SELECT 'PC' AS s, 'TLE' AS l, 'D' AS se, 'Mécanique' AS chapter, 1 AS position
  UNION ALL SELECT 'PC' AS s, 'TLE' AS l, 'D' AS se, 'Oscillations' AS chapter, 2 AS position
  UNION ALL SELECT 'PC' AS s, 'TLE' AS l, 'D' AS se, 'Électricité' AS chapter, 3 AS position
  UNION ALL SELECT 'PC' AS s, 'TLE' AS l, 'D' AS se, 'Électromagnétisme' AS chapter, 4 AS position
  UNION ALL SELECT 'PC' AS s, 'TLE' AS l, 'D' AS se, 'Radioactivité' AS chapter, 5 AS position
  UNION ALL SELECT 'PC' AS s, 'TLE' AS l, 'D' AS se, 'Chimie' AS chapter, 6 AS position
  UNION ALL SELECT 'PC' AS s, 'TLE' AS l, 'D' AS se, 'Chimie organique' AS chapter, 7 AS position
) v
JOIN subjects su ON su.code = v.s
JOIN levels lv ON lv.code = v.l
LEFT JOIN series se ON se.level_id = lv.id AND se.code = v.se
WHERE v.se IS NULL OR se.id IS NOT NULL;
