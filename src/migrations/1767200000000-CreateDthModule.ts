import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Non-destructive additive migration for the DTH Hub module.
 * - Extends `users.userType` enum with 'Dth-Delar' and 'Dth-Customer'
 * - Creates 9 isolated `dth_*` tables using IF NOT EXISTS
 * - Compatible with both PostgreSQL and MySQL
 * - Never drops or alters existing business data
 */
export class CreateDthModule1767200000000 implements MigrationInterface {
  name = "CreateDthModule1767200000000";

  public async up(queryRunner: QueryRunner): Promise<void> {
    const dbType = queryRunner.connection.options.type;

    if (dbType === "postgres") {
      // 1. Safely extend users_usertype_enum (PostgreSQL ignores duplicates)
      await queryRunner.query(`
        DO $$
        BEGIN
          IF EXISTS (SELECT 1 FROM pg_type WHERE typname = 'users_usertype_enum') THEN
            ALTER TYPE "users_usertype_enum" ADD VALUE IF NOT EXISTS 'Dth-Delar';
            ALTER TYPE "users_usertype_enum" ADD VALUE IF NOT EXISTS 'Dth-Customer';
          END IF;
        END$$;
      `);

      // 2. Create isolated DTH tables
      await queryRunner.query(`
        CREATE TABLE IF NOT EXISTS "dth_connections" (
          "id" SERIAL PRIMARY KEY,
          "created_at" TIMESTAMP NOT NULL DEFAULT now(),
          "updated_at" TIMESTAMP NOT NULL DEFAULT now(),
          "user_id" INT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
          "nickname" VARCHAR(120) NOT NULL,
          "operatorId" VARCHAR(32) NOT NULL,
          "subscriberId" VARCHAR(32) NOT NULL,
          "vcNumber" VARCHAR(40),
          "stbModel" VARCHAR(120),
          "boxStatus" VARCHAR(24) NOT NULL DEFAULT 'Active',
          "signalQuality" INT NOT NULL DEFAULT 88,
          "balance" DECIMAL(12,2) NOT NULL DEFAULT 0,
          "validUntil" VARCHAR(40) NOT NULL,
          "monthlyBurn" DECIMAL(12,2) NOT NULL DEFAULT 365,
          "activePackId" VARCHAR(80) NOT NULL,
          "addonChannelIds" JSON,
          "autoPay" BOOLEAN NOT NULL DEFAULT false,
          "lastSignalRefresh" VARCHAR(40),
          "isDefault" BOOLEAN NOT NULL DEFAULT false
        );
      `);
      await queryRunner.query(`CREATE INDEX IF NOT EXISTS "IDX_dth_conn_user" ON "dth_connections" ("user_id");`);
      await queryRunner.query(`CREATE INDEX IF NOT EXISTS "IDX_dth_conn_op_sub" ON "dth_connections" ("operatorId", "subscriberId");`);

      await queryRunner.query(`
        CREATE TABLE IF NOT EXISTS "dth_dealer_profiles" (
          "id" SERIAL PRIMARY KEY,
          "created_at" TIMESTAMP NOT NULL DEFAULT now(),
          "updated_at" TIMESTAMP NOT NULL DEFAULT now(),
          "user_id" INT NOT NULL UNIQUE REFERENCES "users"("id") ON DELETE CASCADE,
          "dealerId" VARCHAR(32) NOT NULL UNIQUE,
          "shopName" VARCHAR(180) NOT NULL,
          "walletBalance" DECIMAL(14,2) NOT NULL DEFAULT 0,
          "commissionRate" DECIMAL(6,4) NOT NULL DEFAULT 0.025,
          "todayRecharges" INT NOT NULL DEFAULT 0,
          "todayVolume" DECIMAL(14,2) NOT NULL DEFAULT 0,
          "todayCommission" DECIMAL(12,2) NOT NULL DEFAULT 0,
          "statsDate" VARCHAR(16)
        );
      `);

      await queryRunner.query(`
        CREATE TABLE IF NOT EXISTS "dth_dealer_lookups" (
          "id" SERIAL PRIMARY KEY,
          "created_at" TIMESTAMP NOT NULL DEFAULT now(),
          "updated_at" TIMESTAMP NOT NULL DEFAULT now(),
          "dealer_user_id" INT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
          "operatorId" VARCHAR(32) NOT NULL,
          "subscriberId" VARCHAR(32) NOT NULL,
          "customerName" VARCHAR(140) NOT NULL,
          "mobileMasked" VARCHAR(40),
          "city" VARCHAR(100),
          "vcNumber" VARCHAR(40),
          "stbModel" VARCHAR(120),
          "boxStatus" VARCHAR(24) NOT NULL DEFAULT 'Active',
          "signalQuality" INT NOT NULL DEFAULT 85,
          "balance" DECIMAL(12,2) NOT NULL DEFAULT 0,
          "validUntil" VARCHAR(40) NOT NULL,
          "monthlyBurn" DECIMAL(12,2) NOT NULL DEFAULT 365,
          "activePackName" VARCHAR(140) NOT NULL DEFAULT 'Hindi Family HD',
          "addonCount" INT NOT NULL DEFAULT 0,
          "channelCount" INT NOT NULL DEFAULT 68,
          "lastRechargeDate" VARCHAR(40),
          "lastRechargeAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
          "lastSignalRefresh" VARCHAR(40),
          "recommendedAmount" DECIMAL(12,2) NOT NULL DEFAULT 499,
          "isSaved" BOOLEAN NOT NULL DEFAULT false,
          "isSimulated" BOOLEAN NOT NULL DEFAULT false,
          "lookedUpAt" VARCHAR(40) NOT NULL,
          UNIQUE ("dealer_user_id", "operatorId", "subscriberId")
        );
      `);

      await queryRunner.query(`
        CREATE TABLE IF NOT EXISTS "dth_packs" (
          "id" SERIAL PRIMARY KEY,
          "created_at" TIMESTAMP NOT NULL DEFAULT now(),
          "updated_at" TIMESTAMP NOT NULL DEFAULT now(),
          "code" VARCHAR(80) NOT NULL UNIQUE,
          "name" VARCHAR(160) NOT NULL,
          "description" TEXT NOT NULL,
          "monthlyPrice" DECIMAL(10,2) NOT NULL,
          "channelCount" INT NOT NULL DEFAULT 0,
          "hdCount" INT NOT NULL DEFAULT 0,
          "language" VARCHAR(80) NOT NULL,
          "tag" VARCHAR(60),
          "badgeColor" VARCHAR(24) NOT NULL DEFAULT '#2563EB',
          "highlights" JSON,
          "includedChannelIds" JSON,
          "isActive" BOOLEAN NOT NULL DEFAULT true
        );
      `);

      await queryRunner.query(`
        CREATE TABLE IF NOT EXISTS "dth_channels" (
          "id" SERIAL PRIMARY KEY,
          "created_at" TIMESTAMP NOT NULL DEFAULT now(),
          "updated_at" TIMESTAMP NOT NULL DEFAULT now(),
          "code" VARCHAR(80) NOT NULL UNIQUE,
          "name" VARCHAR(160) NOT NULL,
          "channelNumber" INT NOT NULL,
          "category" VARCHAR(60) NOT NULL,
          "language" VARCHAR(60) NOT NULL,
          "isHD" BOOLEAN NOT NULL DEFAULT false,
          "price" DECIMAL(8,2) NOT NULL,
          "shortCode" VARCHAR(12) NOT NULL,
          "color" VARCHAR(24) NOT NULL DEFAULT '#2563EB',
          "isActive" BOOLEAN NOT NULL DEFAULT true
        );
      `);

      await queryRunner.query(`
        CREATE TABLE IF NOT EXISTS "dth_transactions" (
          "id" SERIAL PRIMARY KEY,
          "created_at" TIMESTAMP NOT NULL DEFAULT now(),
          "updated_at" TIMESTAMP NOT NULL DEFAULT now(),
          "user_id" INT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
          "connection_id" INT REFERENCES "dth_connections"("id") ON DELETE SET NULL,
          "dealer_user_id" INT,
          "connectionName" VARCHAR(160) NOT NULL,
          "operatorId" VARCHAR(32) NOT NULL,
          "subscriberId" VARCHAR(32) NOT NULL,
          "type" VARCHAR(32) NOT NULL,
          "title" VARCHAR(200) NOT NULL,
          "amount" DECIMAL(12,2) NOT NULL,
          "discount" DECIMAL(12,2) NOT NULL DEFAULT 0,
          "promoCode" VARCHAR(40),
          "commission" DECIMAL(12,2) NOT NULL DEFAULT 0,
          "paymentMethod" VARCHAR(40) NOT NULL,
          "status" VARCHAR(24) NOT NULL DEFAULT 'Pending',
          "validityAddedDays" INT,
          "referenceId" VARCHAR(80) NOT NULL UNIQUE,
          "providerRef" VARCHAR(120),
          "idempotencyKey" VARCHAR(120),
          "isSimulated" BOOLEAN NOT NULL DEFAULT false
        );
      `);
      await queryRunner.query(`CREATE INDEX IF NOT EXISTS "IDX_dth_tx_user" ON "dth_transactions" ("user_id");`);
      await queryRunner.query(`CREATE INDEX IF NOT EXISTS "IDX_dth_tx_dealer" ON "dth_transactions" ("dealer_user_id");`);
      await queryRunner.query(`CREATE INDEX IF NOT EXISTS "IDX_dth_tx_idem" ON "dth_transactions" ("idempotencyKey");`);

      await queryRunner.query(`
        CREATE TABLE IF NOT EXISTS "dth_tickets" (
          "id" SERIAL PRIMARY KEY,
          "created_at" TIMESTAMP NOT NULL DEFAULT now(),
          "updated_at" TIMESTAMP NOT NULL DEFAULT now(),
          "ticketCode" VARCHAR(40) NOT NULL UNIQUE,
          "user_id" INT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
          "connection_id" INT REFERENCES "dth_connections"("id") ON DELETE SET NULL,
          "connectionName" VARCHAR(160) NOT NULL,
          "category" VARCHAR(80) NOT NULL,
          "description" TEXT NOT NULL,
          "status" VARCHAR(24) NOT NULL DEFAULT 'Open',
          "etaText" VARCHAR(160)
        );
      `);

      await queryRunner.query(`
        CREATE TABLE IF NOT EXISTS "dth_wallet_transactions" (
          "id" SERIAL PRIMARY KEY,
          "created_at" TIMESTAMP NOT NULL DEFAULT now(),
          "updated_at" TIMESTAMP NOT NULL DEFAULT now(),
          "dealer_user_id" INT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
          "type" VARCHAR(32) NOT NULL,
          "amount" DECIMAL(14,2) NOT NULL,
          "balanceBefore" DECIMAL(14,2) NOT NULL,
          "balanceAfter" DECIMAL(14,2) NOT NULL,
          "referenceId" VARCHAR(80) NOT NULL UNIQUE,
          "description" VARCHAR(240),
          "idempotencyKey" VARCHAR(120)
        );
      `);

      await queryRunner.query(`
        CREATE TABLE IF NOT EXISTS "dth_payments" (
          "id" SERIAL PRIMARY KEY,
          "created_at" TIMESTAMP NOT NULL DEFAULT now(),
          "updated_at" TIMESTAMP NOT NULL DEFAULT now(),
          "user_id" INT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
          "purpose" VARCHAR(40) NOT NULL,
          "amount" DECIMAL(14,2) NOT NULL,
          "currency" VARCHAR(10) NOT NULL DEFAULT 'INR',
          "method" VARCHAR(40) NOT NULL DEFAULT 'Razorpay',
          "razorpayOrderId" VARCHAR(100),
          "razorpayPaymentId" VARCHAR(100),
          "referenceId" VARCHAR(160),
          "status" VARCHAR(24) NOT NULL DEFAULT 'created',
          "metadata" JSON
        );
      `);
    } else {
      // MySQL / MariaDB: extend enum non-destructively (keeps all existing values)
      await queryRunner.query(`
        ALTER TABLE \`users\`
        MODIFY COLUMN \`userType\` ENUM(
          'Super_Admin','Admin','Branch','Employee','Branch_Manager',
          'Shopkeeper','Delivery_Boy','Customer','Hospital_Admin',
          'Doctor','Pharmacist','Receptionist','Dth-Delar','Dth-Customer'
        ) NOT NULL DEFAULT 'Customer';
      `);
      // Local dev uses sync-db / DB_SYNC=true to create IF NOT EXISTS entity tables cleanly
    }

    // Seed role master rows idempotently
    for (const roleName of ["Dth-Delar", "Dth-Customer"]) {
      if (dbType === "postgres") {
        await queryRunner.query(
          `INSERT INTO "roles" ("name", "isActive") VALUES ($1, true) ON CONFLICT ("name") DO NOTHING`,
          [roleName]
        );
      } else {
        await queryRunner.query(
          `INSERT IGNORE INTO \`roles\` (\`name\`, \`isActive\`) VALUES (?, 1)`,
          [roleName]
        );
      }
    }
  }

  public async down(_queryRunner: QueryRunner): Promise<void> {
    // Deliberately non-destructive: do NOT drop DTH tables or enum values automatically
    // to prevent accidental loss of production user/financial records.
  }
}
