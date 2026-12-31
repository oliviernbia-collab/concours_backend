-- Migration 006 : les 31 régions administratives de Côte d'Ivoire, rattachées à leurs districts.
-- La table « regions » contient les 14 districts (12 districts + districts autonomes d'Abidjan et de Yamoussoukro).
-- Les districts autonomes n'ont pas de région : admin_region_id reste NULL pour leurs établissements.
-- Découpage administratif de 2011 — à faire confirmer par le porteur du projet.

CREATE TABLE admin_regions (
  id          INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  district_id INT UNSIGNED NOT NULL,
  name        VARCHAR(80) NOT NULL UNIQUE,
  capital     VARCHAR(80) NOT NULL,            -- chef-lieu
  FOREIGN KEY (district_id) REFERENCES regions(id)
) ENGINE=InnoDB;

INSERT INTO admin_regions (district_id, name, capital)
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

-- Établissements : région administrative (NULL dans les districts autonomes)
ALTER TABLE schools ADD COLUMN admin_region_id INT UNSIGNED NULL AFTER region_id,
  ADD CONSTRAINT fk_school_admin_region FOREIGN KEY (admin_region_id) REFERENCES admin_regions(id);
-- Reprise des données : le champ texte « district » contenait souvent déjà le nom de la région
UPDATE schools s JOIN admin_regions ar ON ar.name = s.district AND ar.district_id = s.region_id SET s.admin_region_id = ar.id;
UPDATE schools s JOIN admin_regions ar ON ar.capital = s.city AND ar.district_id = s.region_id SET s.admin_region_id = ar.id WHERE s.admin_region_id IS NULL;
