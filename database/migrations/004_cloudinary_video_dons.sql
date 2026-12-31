-- Migration 004 : stockage Cloudinary (adresses https plus longues), vidéo des actualités, dons en ligne (Jèko)

-- Une adresse Cloudinary dépasse 80 caractères
ALTER TABLE users MODIFY avatar_file VARCHAR(255) NULL;
ALTER TABLE news MODIFY cover_file VARCHAR(255) NULL;
-- Vidéo facultative d'une actualité (hébergée sur Cloudinary)
ALTER TABLE news ADD COLUMN video_url VARCHAR(255) NULL AFTER cover_file;

-- Dons « Je veux soutenir » payés par mobile money via Jèko (Wave, MTN, Orange, Moov, Djamo).
-- Visibles uniquement par le super administrateur.
CREATE TABLE donations (
  id               INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  reference        VARCHAR(40)  NOT NULL UNIQUE,          -- référence unique envoyée à Jèko
  amount_xof       INT UNSIGNED NOT NULL,                  -- montant en francs CFA
  payment_method   ENUM('wave','mtn','orange','moov','djamo') NOT NULL,
  donor_name       VARCHAR(120) NULL,                      -- NULL = don anonyme
  donor_email      VARCHAR(160) NULL,
  donor_phone      VARCHAR(30)  NULL,
  message          VARCHAR(500) NULL,
  status           ENUM('pending','success','error') NOT NULL DEFAULT 'pending',
  error_reason     VARCHAR(40)  NULL,                      -- FAILED, EXPIRED…
  jeko_request_id  VARCHAR(64)  NULL,                      -- identifiant de la demande de paiement Jèko
  jeko_transaction_id VARCHAR(64) NULL,
  fees_xof         INT UNSIGNED NULL,                      -- frais prélevés par Jèko
  payer_label      VARCHAR(160) NULL,                      -- nom / numéro du payeur renvoyés par l'opérateur
  paid_at          DATETIME NULL,
  created_at       DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at       DATETIME NULL ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_donations_status (status, created_at),
  INDEX idx_donations_request (jeko_request_id)
) ENGINE=InnoDB;
