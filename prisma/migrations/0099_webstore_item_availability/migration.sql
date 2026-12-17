-- =============================================================================
-- Migration 0099: Time-limited webstore products (availableFrom / availableUntil)
-- =============================================================================
-- Adds optional availability windows to webstoreItemSettings, letting staff
-- put products on sale for a fixed period (e.g. "available for 2 weeks").
--
-- Both columns are nullable:
--   NULL availableFrom  = available immediately (no start gate)
--   NULL availableUntil = available indefinitely (no end gate)
--   Both NULL           = always available (the default, same as before)
--
-- The storefront and checkout filter on these at query time; nothing else
-- changes. The existing webstore_visibility scheduler action still works for
-- manual show/hide, and can be combined with these for extra control.
-- =============================================================================

DROP PROCEDURE IF EXISTS _zander_migrate_0099;

CREATE PROCEDURE _zander_migrate_0099()
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME   = 'webstoreItemSettings'
          AND COLUMN_NAME  = 'availableFrom'
    ) THEN
        ALTER TABLE `webstoreItemSettings`
            ADD COLUMN `availableFrom`  DATETIME NULL DEFAULT NULL AFTER `sortOrder`,
            ADD COLUMN `availableUntil` DATETIME NULL DEFAULT NULL AFTER `availableFrom`;
    END IF;
END;

CALL _zander_migrate_0099();

DROP PROCEDURE IF EXISTS _zander_migrate_0099;
