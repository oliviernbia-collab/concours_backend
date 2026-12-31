-- Migration 007 : référentiels de base créés par les migrations (et plus seulement par le script de démonstration).
-- Indispensable en production, où « db:seed » est interdit : sans eux, aucun rôle, district, niveau ni matière.
-- INSERT IGNORE : sans effet sur une base qui contient déjà ces valeurs (idempotent).

INSERT IGNORE INTO roles (code, label, description) VALUES
  ('admin', 'Administrateur général', 'Configure les sessions, règles, comptes, autorisations, résultats et publications.'),
  ('organisation', 'Comité d''organisation', 'Calendrier, inscriptions, centres, convocations, logistique, communications.'),
  ('pedagogie', 'Responsable pédagogique', 'Programmes, barèmes, banques de questions, sujets, règles de départage.'),
  ('correcteur', 'Correcteur / jury', 'Corrige les réponses ouvertes et valide les notes attribuées.'),
  ('etablissement', 'Responsable d''établissement', 'Administre le dossier de l''école et soumet les candidats.'),
  ('surveillant', 'Surveillant de centre', 'Vérifie présence et identité, consigne les incidents de la finale.'),
  ('candidat', 'Élève candidat', 'Consulte ses convocations, passe les épreuves et voit ses résultats.'),
  ('sponsor', 'Partenaire / sponsor', 'Accède aux rapports de visibilité et statistiques agrégées.');

-- 14 districts (12 districts + 2 districts autonomes)
INSERT IGNORE INTO regions (name) VALUES ('Abidjan'), ('Yamoussoukro'), ('Bas-Sassandra'), ('Comoé'), ('Denguélé'), ('Gôh-Djiboua'),
  ('Lacs'), ('Lagunes'), ('Montagnes'), ('Sassandra-Marahoué'), ('Savanes'), ('Vallée du Bandama'), ('Woroba'), ('Zanzan');

-- 31 régions (même liste que la migration 006, appliquée ici si les districts n'existaient pas encore)
INSERT IGNORE INTO admin_regions (district_id, name, capital)
SELECT r.id, v.name, v.capital FROM (
            SELECT 'Bas-Sassandra' AS d, 'Gbôklé' AS name, 'Sassandra' AS capital
  UNION ALL SELECT 'Bas-Sassandra', 'Nawa', 'Soubré'
  UNION ALL SELECT 'Bas-Sassandra', 'San-Pédro', 'San-Pédro'
  UNION ALL SELECT 'Comoé', 'Indénié-Djuablin', 'Abengourou'
  UNION ALL SELECT 'Comoé', 'Sud-Comoé', 'Aboisso'
  UNION ALL SELECT 'Denguélé', 'Folon', 'Minignan'
  UNION ALL SELECT 'Denguélé', 'Kabadougou', 'Odienné'
  UNION ALL SELECT 'Gôh-Djiboua', 'Gôh', 'Gagnoa'
  UNION ALL SELECT 'Gôh-Djiboua', 'Lôh-Djiboua', 'Divo'
  UNION ALL SELECT 'Lacs', 'Bélier', 'Toumodi'
  UNION ALL SELECT 'Lacs', 'Iffou', 'Daoukro'
  UNION ALL SELECT 'Lacs', 'Moronou', 'Bongouanou'
  UNION ALL SELECT 'Lacs', 'N''Zi', 'Dimbokro'
  UNION ALL SELECT 'Lagunes', 'Agnéby-Tiassa', 'Agboville'
  UNION ALL SELECT 'Lagunes', 'Grands-Ponts', 'Dabou'
  UNION ALL SELECT 'Lagunes', 'La Mé', 'Adzopé'
  UNION ALL SELECT 'Montagnes', 'Cavally', 'Guiglo'
  UNION ALL SELECT 'Montagnes', 'Guémon', 'Duékoué'
  UNION ALL SELECT 'Montagnes', 'Tonkpi', 'Man'
  UNION ALL SELECT 'Sassandra-Marahoué', 'Haut-Sassandra', 'Daloa'
  UNION ALL SELECT 'Sassandra-Marahoué', 'Marahoué', 'Bouaflé'
  UNION ALL SELECT 'Savanes', 'Bagoué', 'Boundiali'
  UNION ALL SELECT 'Savanes', 'Poro', 'Korhogo'
  UNION ALL SELECT 'Savanes', 'Tchologo', 'Ferkessédougou'
  UNION ALL SELECT 'Vallée du Bandama', 'Gbêkê', 'Bouaké'
  UNION ALL SELECT 'Vallée du Bandama', 'Hambol', 'Katiola'
  UNION ALL SELECT 'Woroba', 'Bafing', 'Touba'
  UNION ALL SELECT 'Woroba', 'Béré', 'Mankono'
  UNION ALL SELECT 'Woroba', 'Worodougou', 'Séguéla'
  UNION ALL SELECT 'Zanzan', 'Bounkani', 'Bouna'
  UNION ALL SELECT 'Zanzan', 'Gontougo', 'Bondoukou'
) v JOIN regions r ON r.name = v.d;

-- Niveaux, séries de Terminale, matières
INSERT IGNORE INTO levels (code, name) VALUES ('3E', '3e'), ('TLE', 'Terminale');
INSERT IGNORE INTO series (level_id, code, name) SELECT l.id, v.code, v.name FROM (
            SELECT 'A' AS code, 'Série A (littéraire)' AS name
  UNION ALL SELECT 'C', 'Série C (mathématiques)'
  UNION ALL SELECT 'D', 'Série D (sciences expérimentales)'
) v JOIN levels l ON l.code = 'TLE';
INSERT IGNORE INTO subjects (code, name, color, icon) VALUES
  ('FR', 'Français', '#7C3AED', 'feather-pointed'), ('EN', 'Anglais', '#0F9D8A', 'language'),
  ('MATH', 'Mathématiques', '#2563EB', 'square-root-variable'), ('PC', 'Physique-Chimie', '#F59E0B', 'flask');
