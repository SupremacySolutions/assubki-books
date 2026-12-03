-- When the people on a pre-order list were told its book had arrived.
-- Set in the same statement that queues their email, so a second delivery of
-- the same title, or a retried receipt, never writes to them twice.
ALTER TABLE preorders ADD COLUMN arrival_mailed_at INTEGER;
