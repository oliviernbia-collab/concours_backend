-- Migration 002 : photo de profil des utilisateurs + messages de contact adressés au super administrateur

-- Photo de profil : nom de fichier aléatoire dans storage/avatars/ (NULL = initiales affichées)
ALTER TABLE users ADD COLUMN avatar_file VARCHAR(80) NULL AFTER last_name;

-- Messages envoyés depuis le bouton « Contact » (site web et application mobile)
CREATE TABLE contact_messages (
  id          INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id     INT UNSIGNED NULL,                  -- expéditeur connecté (NULL = visiteur)
  name        VARCHAR(120) NOT NULL,
  email       VARCHAR(160) NULL,
  phone       VARCHAR(30)  NULL,
  subject     VARCHAR(160) NOT NULL,
  message     TEXT NOT NULL,
  source      ENUM('web','mobile') NOT NULL DEFAULT 'web',
  status      ENUM('new','read','replied','archived') NOT NULL DEFAULT 'new',
  reply       TEXT NULL,                          -- réponse du super administrateur
  replied_by  INT UNSIGNED NULL,
  replied_at  DATETIME NULL,
  created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
  FOREIGN KEY (replied_by) REFERENCES users(id) ON DELETE SET NULL,
  INDEX idx_contact_status (status, created_at)
) ENGINE=InnoDB;
