-- =============================================================================
-- Migration: Dynamic Banner Management System (PostgreSQL)
-- Date: 2026-12-19
-- Safe & idempotent: never drops or modifies existing production tables.
-- =============================================================================

CREATE TABLE IF NOT EXISTS "banners" (
  "id"                   SERIAL PRIMARY KEY,
  "title"                VARCHAR(200) NOT NULL,
  "description"          TEXT,
  "desktop_image_url"    VARCHAR(1000),
  "mobile_image_url"     VARCHAR(1000),
  "tablet_image_url"     VARCHAR(1000),
  "banner_type"          VARCHAR(40) NOT NULL DEFAULT 'promotional',
  "redirect_type"        VARCHAR(40) NOT NULL DEFAULT 'internal_page',
  "redirect_target_id"   INTEGER,
  "redirect_url"         VARCHAR(1000),
  "primary_category_id"  INTEGER REFERENCES "categories"("id") ON DELETE SET NULL,
  "subcategory_id"       INTEGER REFERENCES "categories"("id") ON DELETE SET NULL,
  "display_platform"     VARCHAR(20) NOT NULL DEFAULT 'both',
  "display_order"        INTEGER NOT NULL DEFAULT 0,
  "start_date"           TIMESTAMP WITH TIME ZONE,
  "end_date"             TIMESTAMP WITH TIME ZONE,
  "status"               VARCHAR(20) NOT NULL DEFAULT 'inactive',
  "manually_deactivated" BOOLEAN NOT NULL DEFAULT FALSE,
  "campaign_name"        VARCHAR(150),
  "internal_ref"         VARCHAR(150),
  "image_metadata"       TEXT,
  "created_by"           INTEGER REFERENCES "users"("id") ON DELETE SET NULL,
  "updated_by"           INTEGER REFERENCES "users"("id") ON DELETE SET NULL,
  "created_at"           TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updated_at"           TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS "IDX_banners_status"      ON "banners" ("status");
CREATE INDEX IF NOT EXISTS "IDX_banners_platform"    ON "banners" ("display_platform");
CREATE INDEX IF NOT EXISTS "IDX_banners_order"       ON "banners" ("display_order");
CREATE INDEX IF NOT EXISTS "IDX_banners_dates"       ON "banners" ("start_date", "end_date");
CREATE INDEX IF NOT EXISTS "IDX_banners_primary_cat" ON "banners" ("primary_category_id");
CREATE INDEX IF NOT EXISTS "IDX_banners_sub_cat"     ON "banners" ("subcategory_id");

CREATE TABLE IF NOT EXISTS "banner_categories" (
  "id"          SERIAL PRIMARY KEY,
  "banner_id"   INTEGER NOT NULL REFERENCES "banners"("id") ON DELETE CASCADE,
  "category_id" INTEGER NOT NULL REFERENCES "categories"("id") ON DELETE CASCADE,
  "is_primary"  BOOLEAN NOT NULL DEFAULT FALSE,
  "created_at"  TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS "UQ_banner_category"
  ON "banner_categories" ("banner_id", "category_id");
CREATE INDEX IF NOT EXISTS "IDX_banner_categories_banner"
  ON "banner_categories" ("banner_id");
CREATE INDEX IF NOT EXISTS "IDX_banner_categories_category"
  ON "banner_categories" ("category_id");

CREATE TABLE IF NOT EXISTS "banner_analytics_events" (
  "id"            SERIAL PRIMARY KEY,
  "banner_id"     INTEGER NOT NULL REFERENCES "banners"("id") ON DELETE CASCADE,
  "event_type"    VARCHAR(20) NOT NULL,
  "platform"      VARCHAR(20) NOT NULL DEFAULT 'web',
  "session_id"    VARCHAR(128),
  "category_id"   INTEGER,
  "campaign_name" VARCHAR(150),
  "created_at"    TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS "IDX_banner_analytics_banner"
  ON "banner_analytics_events" ("banner_id");
CREATE INDEX IF NOT EXISTS "IDX_banner_analytics_type"
  ON "banner_analytics_events" ("event_type");
CREATE INDEX IF NOT EXISTS "IDX_banner_analytics_platform"
  ON "banner_analytics_events" ("platform");
CREATE INDEX IF NOT EXISTS "IDX_banner_analytics_created"
  ON "banner_analytics_events" ("created_at");
CREATE INDEX IF NOT EXISTS "IDX_banner_analytics_dedup"
  ON "banner_analytics_events" ("banner_id", "event_type", "session_id", "created_at");

CREATE TABLE IF NOT EXISTS "banner_audit_logs" (
  "id"                 SERIAL PRIMARY KEY,
  "banner_id"          INTEGER,
  "action"             VARCHAR(60) NOT NULL,
  "performed_by"       INTEGER,
  "performed_by_email" VARCHAR(200),
  "changes"            TEXT,
  "ip_address"         VARCHAR(64),
  "created_at"         TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS "IDX_banner_audit_banner"
  ON "banner_audit_logs" ("banner_id");
CREATE INDEX IF NOT EXISTS "IDX_banner_audit_created"
  ON "banner_audit_logs" ("created_at");

CREATE TABLE IF NOT EXISTS "banner_settings" (
  "id"          SERIAL PRIMARY KEY,
  "key"         VARCHAR(100) NOT NULL UNIQUE,
  "value"       TEXT NOT NULL,
  "description" VARCHAR(300),
  "updated_by"  INTEGER,
  "updated_at"  TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);
