-- =============================================================================
-- Rollback: Dynamic Banner Management System (PostgreSQL)
-- Date: 2026-12-19
-- Only removes banner-module tables. Existing tables remain untouched.
-- =============================================================================

DROP TABLE IF EXISTS "banner_analytics_events";
DROP TABLE IF EXISTS "banner_categories";
DROP TABLE IF EXISTS "banner_audit_logs";
DROP TABLE IF EXISTS "banner_settings";
DROP TABLE IF EXISTS "banners";
