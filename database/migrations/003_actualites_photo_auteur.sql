-- Migration 003 : photo de couverture des actualités + traçabilité des modifications
-- (l'auteur était déjà enregistré dans author_id ; on ajoute qui a modifié en dernier, et quand)

ALTER TABLE news
  ADD COLUMN cover_file VARCHAR(80) NULL AFTER content,
  ADD COLUMN updated_by INT UNSIGNED NULL AFTER author_id,
  ADD COLUMN updated_at DATETIME NULL AFTER created_at,
  ADD CONSTRAINT fk_news_updated_by FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL;
