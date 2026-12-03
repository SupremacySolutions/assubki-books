-- A shipment title is a book with a shipment_id until it is promoted.
ALTER TABLE preorders ADD COLUMN shipment_title_id INTEGER REFERENCES books(id) ON DELETE SET NULL;
CREATE INDEX idx_preorders_shipment_title ON preorders(shipment_title_id)
  WHERE shipment_title_id IS NOT NULL;
