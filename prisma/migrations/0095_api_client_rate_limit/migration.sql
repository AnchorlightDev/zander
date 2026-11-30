-- =============================================================================
-- Migration 0095: per-client API rate limit
-- =============================================================================
-- Each API client may override the default per-minute limit
-- (apiRateLimit.perMinute in site settings):
--   NULL = use the default
--   0    = unlimited
--   n    = n requests per minute across /api/*
-- This app's own internal self-call client is always unlimited in code.
-- =============================================================================

ALTER TABLE apiClients ADD COLUMN rateLimitPerMinute INT NULL;
