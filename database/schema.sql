-- =====================================================================
--  Plateforme nationale du Concours Interscolaire d'Excellence (CI)
--  Base de données : db_concours  (MySQL 8 / MariaDB 10.4+)
--  Modèle conforme à la section 7 du cahier des charges v1.0
-- =====================================================================

DROP DATABASE IF EXISTS db_concours;
CREATE DATABASE db_concours CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE db_concours;

-- ---------------------------------------------------------------------
-- Utilisateurs, rôles
-- ---------------------------------------------------------------------
CREATE TABLE roles (
  id          INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  code        VARCHAR(40)  NOT NULL UNIQUE,
  label       VARCHAR(120) NOT NULL,
  description VARCHAR(255) NULL
) ENGINE=InnoDB;

CREATE TABLE users (
  id             INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  email          VARCHAR(160) NULL UNIQUE,
  phone          VARCHAR(30)  NULL UNIQUE,
  password_hash  VARCHAR(255) NOT NULL,
  first_name     VARCHAR(80)  NOT NULL,
  last_name      VARCHAR(80)  NOT NULL,
  status         ENUM('active','suspended','pending') NOT NULL DEFAULT 'active',
  failed_logins  INT UNSIGNED NOT NULL DEFAULT 0,
  locked_until   DATETIME NULL,
  token_version  INT UNSIGNED NOT NULL DEFAULT 0,
  totp_secret    VARCHAR(64) NULL,                 -- secret de double authentification (base32)
  totp_enabled   TINYINT(1) NOT NULL DEFAULT 0,      -- 1 = code à 6 chiffres exigé à la connexion
  last_login     DATETIME NULL,
  created_at     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE TABLE user_roles (
  user_id INT UNSIGNED NOT NULL,
  role_id INT UNSIGNED NOT NULL,
  PRIMARY KEY (user_id, role_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (role_id) REFERENCES roles(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- Référentiels
-- ---------------------------------------------------------------------
CREATE TABLE regions (
  id   INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(80) NOT NULL UNIQUE
) ENGINE=InnoDB;

CREATE TABLE levels (
  id    INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  code  VARCHAR(10) NOT NULL UNIQUE,
  name  VARCHAR(60) NOT NULL
) ENGINE=InnoDB;

CREATE TABLE series (
  id       INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  level_id INT UNSIGNED NOT NULL,
  code     VARCHAR(10) NOT NULL,
  name     VARCHAR(60) NOT NULL,
  UNIQUE KEY uq_series (level_id, code),
  FOREIGN KEY (level_id) REFERENCES levels(id)
) ENGINE=InnoDB;

CREATE TABLE subjects (
  id    INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  code  VARCHAR(10) NOT NULL UNIQUE,
  name  VARCHAR(60) NOT NULL,
  color VARCHAR(10) NOT NULL DEFAULT '#2563EB',
  icon  VARCHAR(40) NOT NULL DEFAULT 'book'
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- Établissements (M02)
-- ---------------------------------------------------------------------
CREATE TABLE schools (
  id             INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name           VARCHAR(160) NOT NULL,
  code           VARCHAR(30)  NOT NULL UNIQUE,
  type           ENUM('public','prive','confessionnel') NOT NULL DEFAULT 'public',
  region_id      INT UNSIGNED NOT NULL,
  district       VARCHAR(80)  NULL,
  city           VARCHAR(80)  NULL,
  address        VARCHAR(255) NULL,
  email          VARCHAR(160) NULL,
  phone          VARCHAR(30)  NULL,
  principal_name VARCHAR(120) NULL,
  status         ENUM('pending','validated','rejected','suspended') NOT NULL DEFAULT 'pending',
  rejection_reason VARCHAR(255) NULL,
  validated_by   INT UNSIGNED NULL,
  validated_at   DATETIME NULL,
  created_at     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_school_status (status),
  FOREIGN KEY (region_id)    REFERENCES regions(id),
  FOREIGN KEY (validated_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE school_users (
  id         INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id    INT UNSIGNED NOT NULL,
  school_id  INT UNSIGNED NOT NULL,
  function_title VARCHAR(80) NOT NULL DEFAULT 'Responsable',
  valid_from DATE NULL,
  valid_to   DATE NULL,
  UNIQUE KEY uq_school_user (user_id, school_id),
  FOREIGN KEY (user_id)   REFERENCES users(id)   ON DELETE CASCADE,
  FOREIGN KEY (school_id) REFERENCES schools(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- Éditions / sessions (M04)
-- ---------------------------------------------------------------------
CREATE TABLE editions (
  id                 INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name               VARCHAR(160) NOT NULL,
  year               SMALLINT UNSIGNED NOT NULL UNIQUE,
  registration_start DATE NOT NULL,
  registration_end   DATE NOT NULL,
  qualif_start       DATETIME NOT NULL,
  qualif_end         DATETIME NOT NULL,
  appeal_days        TINYINT UNSIGNED NOT NULL DEFAULT 5,
  final_date         DATE NULL,
  finalists_per_exam SMALLINT UNSIGNED NOT NULL DEFAULT 10,
  qualif_threshold   DECIMAL(5,2) NOT NULL DEFAULT 50.00,
  tie_break_rule     VARCHAR(255) NOT NULL DEFAULT 'Score décroissant, puis durée de composition croissante, puis soumission la plus ancienne',
  rules_version      VARCHAR(20) NOT NULL DEFAULT '1.0',
  rules_text         TEXT NULL,
  status             ENUM('draft','registration','qualification','grading','appeals','final','closed') NOT NULL DEFAULT 'draft',
  created_at         DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- Candidats (M03) + consentements
-- ---------------------------------------------------------------------
CREATE TABLE students (
  id               INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id          INT UNSIGNED NULL UNIQUE,
  school_id        INT UNSIGNED NOT NULL,
  edition_id       INT UNSIGNED NOT NULL,
  candidate_number VARCHAR(30) NOT NULL UNIQUE,
  first_name       VARCHAR(80) NOT NULL,
  last_name        VARCHAR(80) NOT NULL,
  birth_date       DATE NULL,
  gender           ENUM('F','M') NULL,
  level_id         INT UNSIGNED NOT NULL,
  series_id        INT UNSIGNED NULL,
  status           ENUM('pending','verified','rejected') NOT NULL DEFAULT 'pending',
  special_needs    VARCHAR(255) NULL,
  extra_time_pct   TINYINT UNSIGNED NOT NULL DEFAULT 0, -- temps majoré accordé (0, 25, 33 ou 50 %) — §5.3
  created_at       DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at       DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_student_edition (edition_id, school_id, last_name, first_name, birth_date),
  INDEX idx_student_level (level_id, series_id),
  FOREIGN KEY (user_id)    REFERENCES users(id)    ON DELETE SET NULL,
  FOREIGN KEY (school_id)  REFERENCES schools(id),
  FOREIGN KEY (edition_id) REFERENCES editions(id),
  FOREIGN KEY (level_id)   REFERENCES levels(id),
  FOREIGN KEY (series_id)  REFERENCES series(id)
) ENGINE=InnoDB;

CREATE TABLE consents (
  id            INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  student_id    INT UNSIGNED NOT NULL UNIQUE,
  guardian_name VARCHAR(120) NULL,
  guardian_phone VARCHAR(30) NULL,
  info_notice_given TINYINT(1) NOT NULL DEFAULT 0,
  authorization_given TINYINT(1) NOT NULL DEFAULT 0,
  recorded_by   INT UNSIGNED NULL,
  recorded_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (student_id)  REFERENCES students(id) ON DELETE CASCADE,
  FOREIGN KEY (recorded_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- Banque de questions (M05)
-- ---------------------------------------------------------------------
CREATE TABLE questions (
  id          INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  subject_id  INT UNSIGNED NOT NULL,
  level_id    INT UNSIGNED NOT NULL,
  series_id   INT UNSIGNED NULL,
  chapter     VARCHAR(120) NULL,
  competence  VARCHAR(120) NULL,
  difficulty  TINYINT UNSIGNED NOT NULL DEFAULT 2,
  type        ENUM('mcq','open') NOT NULL DEFAULT 'mcq',
  content     TEXT NOT NULL,
  expected_answer TEXT NULL,
  explanation TEXT NULL,
  points      DECIMAL(5,2) NOT NULL DEFAULT 5.00,
  version     INT UNSIGNED NOT NULL DEFAULT 1,
  status      ENUM('draft','validated','archived') NOT NULL DEFAULT 'draft',
  created_by  INT UNSIGNED NULL,
  validated_by INT UNSIGNED NULL,
  validated_at DATETIME NULL,
  created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_q_scope (subject_id, level_id, series_id, status),
  FOREIGN KEY (subject_id) REFERENCES subjects(id),
  FOREIGN KEY (level_id)   REFERENCES levels(id),
  FOREIGN KEY (series_id)  REFERENCES series(id),
  FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
  FOREIGN KEY (validated_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE question_choices (
  id          INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  question_id INT UNSIGNED NOT NULL,
  label       TEXT NOT NULL,
  is_correct  TINYINT(1) NOT NULL DEFAULT 0,   -- jamais exposé aux candidats
  position    TINYINT UNSIGNED NOT NULL DEFAULT 1,
  FOREIGN KEY (question_id) REFERENCES questions(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- Épreuves (M06)
-- ---------------------------------------------------------------------
CREATE TABLE exams (
  id            INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  edition_id    INT UNSIGNED NOT NULL,
  subject_id    INT UNSIGNED NOT NULL,
  level_id      INT UNSIGNED NOT NULL,
  series_id     INT UNSIGNED NULL,
  phase         ENUM('qualification','final') NOT NULL DEFAULT 'qualification',
  title         VARCHAR(160) NOT NULL,
  instructions  TEXT NULL,
  duration_minutes SMALLINT UNSIGNED NOT NULL DEFAULT 45,
  window_start  DATETIME NOT NULL,
  window_end    DATETIME NOT NULL,
  max_score     DECIMAL(6,2) NOT NULL DEFAULT 100.00,
  shuffle_questions TINYINT(1) NOT NULL DEFAULT 1,
  results_published TINYINT(1) NOT NULL DEFAULT 0,
  results_published_at DATETIME NULL,
  results_final TINYINT(1) NOT NULL DEFAULT 0,
  status        ENUM('draft','published','closed') NOT NULL DEFAULT 'draft',
  created_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_exam_scope (edition_id, level_id, series_id, status),
  FOREIGN KEY (edition_id) REFERENCES editions(id),
  FOREIGN KEY (subject_id) REFERENCES subjects(id),
  FOREIGN KEY (level_id)   REFERENCES levels(id),
  FOREIGN KEY (series_id)  REFERENCES series(id)
) ENGINE=InnoDB;

CREATE TABLE exam_questions (
  exam_id     INT UNSIGNED NOT NULL,
  question_id INT UNSIGNED NOT NULL,
  points      DECIMAL(5,2) NOT NULL,
  position    SMALLINT UNSIGNED NOT NULL DEFAULT 1,
  neutralized TINYINT(1) NOT NULL DEFAULT 0,     -- question annulée
  PRIMARY KEY (exam_id, question_id),
  FOREIGN KEY (exam_id)     REFERENCES exams(id) ON DELETE CASCADE,
  FOREIGN KEY (question_id) REFERENCES questions(id)
) ENGINE=InnoDB;

CREATE TABLE attempts (
  id            INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  exam_id       INT UNSIGNED NOT NULL,
  student_id    INT UNSIGNED NOT NULL,
  started_at    DATETIME NOT NULL,
  deadline_at   DATETIME NOT NULL,           -- calculée côté serveur
  submitted_at  DATETIME NULL,
  status        ENUM('in_progress','submitted','expired','graded') NOT NULL DEFAULT 'in_progress',
  question_order TEXT NOT NULL,              -- JSON : ordre tiré pour ce candidat
  choice_order  TEXT NULL,                   -- JSON : ordre des choix de chaque QCM pour ce candidat
  reopen_count  TINYINT UNSIGNED NOT NULL DEFAULT 0, -- réouvertures autorisées après incident
  reconnections INT UNSIGNED NOT NULL DEFAULT 0,
  incident_note VARCHAR(255) NULL,
  ip_address    VARCHAR(45) NULL,
  UNIQUE KEY uq_attempt (exam_id, student_id),
  FOREIGN KEY (exam_id)    REFERENCES exams(id),
  FOREIGN KEY (student_id) REFERENCES students(id)
) ENGINE=InnoDB;

CREATE TABLE answers (
  id          INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  attempt_id  INT UNSIGNED NOT NULL,
  question_id INT UNSIGNED NOT NULL,
  choice_id   INT UNSIGNED NULL,
  text_answer TEXT NULL,
  auto_score  DECIMAL(5,2) NULL,
  saved_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  save_count  INT UNSIGNED NOT NULL DEFAULT 1,
  UNIQUE KEY uq_answer (attempt_id, question_id),
  FOREIGN KEY (attempt_id)  REFERENCES attempts(id) ON DELETE CASCADE,
  FOREIGN KEY (question_id) REFERENCES questions(id),
  FOREIGN KEY (choice_id)   REFERENCES question_choices(id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- Correction (M07) et résultats
-- ---------------------------------------------------------------------
CREATE TABLE grading_records (
  id         INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  answer_id  INT UNSIGNED NOT NULL,
  grader_id  INT UNSIGNED NOT NULL,
  score      DECIMAL(5,2) NOT NULL,
  comment    VARCHAR(500) NULL,
  round      TINYINT UNSIGNED NOT NULL DEFAULT 1,  -- 1 = 1re correction, 2 = double, 3 = arbitrage
  validated  TINYINT(1) NOT NULL DEFAULT 0,
  locked     TINYINT(1) NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_grading_answer (answer_id),
  FOREIGN KEY (answer_id) REFERENCES answers(id) ON DELETE CASCADE,
  FOREIGN KEY (grader_id) REFERENCES users(id)
) ENGINE=InnoDB;

CREATE TABLE results (
  id           INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  attempt_id   INT UNSIGNED NOT NULL UNIQUE,
  student_id   INT UNSIGNED NOT NULL,
  exam_id      INT UNSIGNED NOT NULL,
  score        DECIMAL(6,2) NOT NULL DEFAULT 0,
  max_score    DECIMAL(6,2) NOT NULL DEFAULT 100,
  duration_seconds INT UNSIGNED NULL,
  pending_manual   INT UNSIGNED NOT NULL DEFAULT 0,
  status       ENUM('provisional','validated','final') NOT NULL DEFAULT 'provisional',
  calc_version INT UNSIGNED NOT NULL DEFAULT 1,
  computed_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_result_exam (exam_id, score),
  FOREIGN KEY (attempt_id) REFERENCES attempts(id) ON DELETE CASCADE,
  FOREIGN KEY (student_id) REFERENCES students(id),
  FOREIGN KEY (exam_id)    REFERENCES exams(id)
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- Classements (M08) : instantanés versionnés
-- ---------------------------------------------------------------------
CREATE TABLE rankings (
  id           INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  edition_id   INT UNSIGNED NOT NULL,
  exam_id      INT UNSIGNED NOT NULL,
  scope        ENUM('national','region','school') NOT NULL DEFAULT 'national',
  scope_value  VARCHAR(80) NULL,
  rule         VARCHAR(255) NOT NULL,
  version      INT UNSIGNED NOT NULL DEFAULT 1,
  status       ENUM('provisional','published','archived') NOT NULL DEFAULT 'provisional',
  created_by   INT UNSIGNED NULL,
  published_by INT UNSIGNED NULL,
  published_at DATETIME NULL,
  created_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_ranking (exam_id, scope, status),
  FOREIGN KEY (edition_id) REFERENCES editions(id),
  FOREIGN KEY (exam_id)    REFERENCES exams(id),
  FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
  FOREIGN KEY (published_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE ranking_entries (
  id         INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  ranking_id INT UNSIGNED NOT NULL,
  student_id INT UNSIGNED NOT NULL,
  position   INT UNSIGNED NOT NULL,
  score      DECIMAL(6,2) NOT NULL,
  qualified  TINYINT(1) NOT NULL DEFAULT 0,
  INDEX idx_entry (ranking_id, position),
  FOREIGN KEY (ranking_id) REFERENCES rankings(id) ON DELETE CASCADE,
  FOREIGN KEY (student_id) REFERENCES students(id)
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- Réclamations (M09)
-- ---------------------------------------------------------------------
CREATE TABLE appeals (
  id          INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  student_id  INT UNSIGNED NOT NULL,
  result_id   INT UNSIGNED NOT NULL,
  reason      TEXT NOT NULL,
  status      ENUM('submitted','in_review','accepted','rejected') NOT NULL DEFAULT 'submitted',
  decision    TEXT NULL,
  score_before DECIMAL(6,2) NULL,
  score_after  DECIMAL(6,2) NULL,
  decided_by  INT UNSIGNED NULL,
  decided_at  DATETIME NULL,
  created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_appeal (student_id, result_id),
  FOREIGN KEY (student_id) REFERENCES students(id),
  FOREIGN KEY (result_id)  REFERENCES results(id) ON DELETE CASCADE,
  FOREIGN KEY (decided_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- Finale (M10)
-- ---------------------------------------------------------------------
CREATE TABLE venues (
  id        INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name      VARCHAR(160) NOT NULL,
  city      VARCHAR(80)  NOT NULL,
  region_id INT UNSIGNED NULL,
  address   VARCHAR(255) NULL,
  capacity  INT UNSIGNED NOT NULL DEFAULT 100,
  FOREIGN KEY (region_id) REFERENCES regions(id)
) ENGINE=InnoDB;

CREATE TABLE final_events (
  id           INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  edition_id   INT UNSIGNED NOT NULL,
  venue_id     INT UNSIGNED NOT NULL,
  subject_id   INT UNSIGNED NOT NULL,
  level_id     INT UNSIGNED NOT NULL,
  event_date   DATE NOT NULL,
  start_time   TIME NOT NULL,
  end_time     TIME NOT NULL,
  instructions TEXT NULL,
  jury_minutes TEXT NULL,              -- procès-verbal
  status       ENUM('planned','ongoing','done') NOT NULL DEFAULT 'planned',
  FOREIGN KEY (edition_id) REFERENCES editions(id),
  FOREIGN KEY (venue_id)   REFERENCES venues(id),
  FOREIGN KEY (subject_id) REFERENCES subjects(id),
  FOREIGN KEY (level_id)   REFERENCES levels(id)
) ENGINE=InnoDB;

CREATE TABLE convocations (
  id             INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  final_event_id INT UNSIGNED NOT NULL,
  student_id     INT UNSIGNED NOT NULL,
  code           VARCHAR(20) NOT NULL UNIQUE,
  seat_number    VARCHAR(10) NULL,
  final_score    DECIMAL(6,2) NULL,
  final_rank     INT UNSIGNED NULL,
  created_at     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_convocation (final_event_id, student_id),
  FOREIGN KEY (final_event_id) REFERENCES final_events(id) ON DELETE CASCADE,
  FOREIGN KEY (student_id)     REFERENCES students(id)
) ENGINE=InnoDB;

CREATE TABLE attendance (
  id             INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  convocation_id INT UNSIGNED NOT NULL UNIQUE,
  present        TINYINT(1) NOT NULL DEFAULT 0,
  identity_checked TINYINT(1) NOT NULL DEFAULT 0,
  checked_by     INT UNSIGNED NULL,
  checked_at     DATETIME NULL,
  FOREIGN KEY (convocation_id) REFERENCES convocations(id) ON DELETE CASCADE,
  FOREIGN KEY (checked_by)     REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE incidents (
  id             INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  final_event_id INT UNSIGNED NULL,
  attempt_id     INT UNSIGNED NULL,
  student_id     INT UNSIGNED NULL,
  category       ENUM('technique','fraude','retard','absence','autre') NOT NULL DEFAULT 'autre',
  description    TEXT NOT NULL,
  decision       TEXT NULL,
  status         ENUM('open','resolved') NOT NULL DEFAULT 'open',
  reported_by    INT UNSIGNED NULL,
  created_at     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (final_event_id) REFERENCES final_events(id) ON DELETE SET NULL,
  FOREIGN KEY (attempt_id)     REFERENCES attempts(id) ON DELETE SET NULL,
  FOREIGN KEY (student_id)     REFERENCES students(id) ON DELETE SET NULL,
  FOREIGN KEY (reported_by)    REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- Récompenses et certificats (M11)
-- ---------------------------------------------------------------------
CREATE TABLE awards (
  id           INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  edition_id   INT UNSIGNED NOT NULL,
  student_id   INT UNSIGNED NOT NULL,
  type         ENUM('trophee','prix','attestation','bourse') NOT NULL DEFAULT 'prix',
  title        VARCHAR(160) NOT NULL,
  rank_obtained INT UNSIGNED NULL,
  sponsor_id   INT UNSIGNED NULL,
  delivered    TINYINT(1) NOT NULL DEFAULT 0,
  delivered_at DATETIME NULL,
  created_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (edition_id) REFERENCES editions(id),
  FOREIGN KEY (student_id) REFERENCES students(id)
) ENGINE=InnoDB;

CREATE TABLE certificates (
  id         INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  student_id INT UNSIGNED NOT NULL,
  edition_id INT UNSIGNED NOT NULL,
  exam_id    INT UNSIGNED NULL,
  type       ENUM('participation','finaliste','laureat') NOT NULL DEFAULT 'participation',
  reference  VARCHAR(40) NOT NULL UNIQUE,     -- référence de vérification publique
  mention    VARCHAR(160) NULL,
  issued_by  INT UNSIGNED NULL,
  issued_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  revoked    TINYINT(1) NOT NULL DEFAULT 0,
  UNIQUE KEY uq_cert (student_id, edition_id, exam_id, type),
  FOREIGN KEY (student_id) REFERENCES students(id),
  FOREIGN KEY (edition_id) REFERENCES editions(id),
  FOREIGN KEY (exam_id)    REFERENCES exams(id) ON DELETE SET NULL,
  FOREIGN KEY (issued_by)  REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- Partenaires (M12)
-- ---------------------------------------------------------------------
CREATE TABLE sponsors (
  id          INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name        VARCHAR(160) NOT NULL,
  tier        ENUM('principal','discipline','technique','institutionnel','media') NOT NULL DEFAULT 'discipline',
  subject_id  INT UNSIGNED NULL,
  logo_url    VARCHAR(255) NULL,
  website     VARCHAR(255) NULL,
  contact_name  VARCHAR(120) NULL,
  contact_email VARCHAR(160) NULL,
  commitment  TEXT NULL,
  amount_fcfa BIGINT UNSIGNED NOT NULL DEFAULT 0,
  in_kind     VARCHAR(255) NULL,
  visibility  VARCHAR(255) NULL,
  status      ENUM('prospect','signed','active','ended') NOT NULL DEFAULT 'prospect',
  user_id     INT UNSIGNED NULL,
  created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (subject_id) REFERENCES subjects(id) ON DELETE SET NULL,
  FOREIGN KEY (user_id)    REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

ALTER TABLE awards ADD FOREIGN KEY (sponsor_id) REFERENCES sponsors(id) ON DELETE SET NULL;

-- ---------------------------------------------------------------------
-- Site public (M01)
-- ---------------------------------------------------------------------
CREATE TABLE news (
  id           INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  title        VARCHAR(200) NOT NULL,
  slug         VARCHAR(220) NOT NULL UNIQUE,
  excerpt      VARCHAR(400) NULL,
  content      TEXT NOT NULL,
  category     VARCHAR(60) NOT NULL DEFAULT 'Actualité',
  status       ENUM('draft','published') NOT NULL DEFAULT 'draft',
  published_at DATETIME NULL,
  author_id    INT UNSIGNED NULL,
  created_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (author_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE faqs (
  id       INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  question VARCHAR(255) NOT NULL,
  answer   TEXT NOT NULL,
  position SMALLINT UNSIGNED NOT NULL DEFAULT 1
) ENGINE=InnoDB;

CREATE TABLE calendar_events (
  id         INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  edition_id INT UNSIGNED NOT NULL,
  step       TINYINT UNSIGNED NOT NULL,
  title      VARCHAR(160) NOT NULL,
  start_date DATE NOT NULL,
  end_date   DATE NULL,
  description VARCHAR(255) NULL,
  FOREIGN KEY (edition_id) REFERENCES editions(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- Notifications (M13) et audit (M14)
-- ---------------------------------------------------------------------
CREATE TABLE notifications (
  id         INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id    INT UNSIGNED NOT NULL,
  channel    ENUM('in_app','email','sms') NOT NULL DEFAULT 'in_app',
  type       VARCHAR(40) NOT NULL DEFAULT 'info',
  title      VARCHAR(160) NOT NULL,
  body       TEXT NOT NULL,
  status     ENUM('queued','sent','failed') NOT NULL DEFAULT 'sent',
  read_at    DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_notif_user (user_id, read_at),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE audit_logs (
  id          BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id     INT UNSIGNED NULL,
  action      VARCHAR(80) NOT NULL,
  target_type VARCHAR(40) NULL,
  target_id   VARCHAR(40) NULL,
  result      ENUM('success','failure') NOT NULL DEFAULT 'success',
  meta        TEXT NULL,
  ip_address  VARCHAR(45) NULL,
  created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_audit_action (action, created_at),
  INDEX idx_audit_user (user_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- Avis / feedbacks des utilisateurs (indicateur de satisfaction, §14)
-- Déposés depuis le site ou l'application, modérés par l'organisation,
-- puis affichés comme témoignages sur la page d'accueil s'ils sont approuvés.
-- ---------------------------------------------------------------------
CREATE TABLE feedbacks (
  id          INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id     INT UNSIGNED NULL,                 -- NULL si déposé par un visiteur anonyme
  author_name VARCHAR(120) NOT NULL,
  author_role VARCHAR(80)  NOT NULL DEFAULT 'Visiteur',  -- ex. « Candidat — Terminale C »
  category    ENUM('plateforme','epreuves','organisation','suggestion','autre') NOT NULL DEFAULT 'plateforme',
  rating      TINYINT UNSIGNED NOT NULL,         -- note de 1 à 5
  message     TEXT NOT NULL,
  status      ENUM('pending','approved','rejected') NOT NULL DEFAULT 'pending',
  reply       TEXT NULL,                         -- réponse éventuelle de l'organisation
  moderated_by INT UNSIGNED NULL,
  moderated_at DATETIME NULL,
  source      ENUM('web','mobile') NOT NULL DEFAULT 'web',
  created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_feedback_status (status, created_at),
  FOREIGN KEY (user_id)      REFERENCES users(id) ON DELETE SET NULL,
  FOREIGN KEY (moderated_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;
