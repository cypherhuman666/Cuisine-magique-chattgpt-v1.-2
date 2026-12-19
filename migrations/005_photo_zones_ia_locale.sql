-- Phase 2 : rattachement des captures photo à une zone et métadonnées OCR.
-- Les migrations 001 à 004 restent strictement inchangées.
ALTER TABLE capture ADD COLUMN emplacement_id TEXT NULL REFERENCES emplacement_stock(id) ON DELETE RESTRICT;
ALTER TABLE proposition_reconnaissance ADD COLUMN texte_etiquette TEXT NULL;
ALTER TABLE proposition_reconnaissance ADD COLUMN quantite_estimee REAL NULL;
ALTER TABLE proposition_reconnaissance ADD COLUMN unite_estimee TEXT NULL;
ALTER TABLE proposition_reconnaissance ADD COLUMN date_limite_lue TEXT NULL;
CREATE INDEX ix_emplacement_parent ON emplacement_stock(foyer_id, parent_id, nom);
CREATE INDEX ix_capture_zone_date ON capture(foyer_id, emplacement_id, horodatage);

INSERT INTO schema_migration(version, nom, applique_le) VALUES (5, 'photo_zones_ia_locale', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
