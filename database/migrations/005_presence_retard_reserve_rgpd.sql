-- Migration 005 : règles d'absence / retard à la finale, sujets de réserve et fuite de sujets,
-- durées de conservation des données personnelles.

-- 1) Finale : tolérance de retard (minutes après l'heure de début) et statut de présence détaillé
ALTER TABLE final_events ADD COLUMN late_tolerance_minutes TINYINT UNSIGNED NOT NULL DEFAULT 15 AFTER end_time;
ALTER TABLE attendance
  ADD COLUMN status ENUM('pending','present','late','absent','excused','disqualified') NOT NULL DEFAULT 'pending' AFTER convocation_id,
  ADD COLUMN arrival_time TIME NULL AFTER identity_checked,
  ADD COLUMN reason VARCHAR(500) NULL AFTER arrival_time;
-- Reprise des pointages existants
UPDATE attendance SET status = IF(present = 1, 'present', 'absent');

-- 2) Banque de questions : questions de réserve et questions compromises (fuite)
ALTER TABLE questions
  MODIFY status ENUM('draft','validated','archived','compromised') NOT NULL DEFAULT 'draft',
  ADD COLUMN is_reserve TINYINT(1) NOT NULL DEFAULT 0 AFTER status,
  ADD COLUMN compromised_at DATETIME NULL AFTER is_reserve,
  ADD COLUMN compromised_reason VARCHAR(500) NULL AFTER compromised_at;

-- 3) Données personnelles : trace des anonymisations (fin de conservation, demande de suppression)
ALTER TABLE students ADD COLUMN anonymized_at DATETIME NULL;
ALTER TABLE editions ADD COLUMN anonymized_at DATETIME NULL;
