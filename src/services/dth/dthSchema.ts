import { DataSource, Table } from "typeorm";
import {
  DthChannel,
  DthConnection,
  DthDealerLookup,
  DthDealerProfile,
  DthPack,
  DthPayment,
  DthSignalRefreshLog,
  DthTicket,
  DthTransaction,
  DthWalletTransaction,
} from "../../entities/dth.entity";
import { User } from "../../entities/user";
import { UserType } from "../../utils/Role-Access";

/**
 * Ordered so parent tables (e.g. dth_connections) are created before
 * child tables that hold foreign keys referencing them (dth_transactions, dth_tickets).
 */
const DTH_ENTITIES = [
  DthConnection,
  DthDealerProfile,
  DthDealerLookup,
  DthPack,
  DthChannel,
  DthTransaction,
  DthTicket,
  DthWalletTransaction,
  DthPayment,
  DthSignalRefreshLog,
] as const;

const DTH_USER_TYPES: UserType[] = [UserType.DTH_DEALER, UserType.DTH_CUSTOMER];

/**
 * Non-destructively ensures the DTH Hub database schema matches the registered
 * TypeORM entities (and UserType enum values) even when DB_SYNC=false in production.
 *
 * - Single source of truth: derives tables, columns, FKs, and indexes directly
 *   from TypeORM EntityMetadata (`src/entities/dth.entity.ts` + `UserType`).
 * - Additive only: creates missing tables and adds missing columns; NEVER drops
 *   or modifies existing tables, columns, or production data.
 */
export async function ensureDthSchema(dataSource: DataSource): Promise<void> {
  const dbType = dataSource.options.type;
  const queryRunner = dataSource.createQueryRunner();

  try {
    await queryRunner.connect();

    // 1. Ensure users.userType enum includes DTH roles (from UserType enum)
    const userMeta = dataSource.getMetadata(User);
    const userTableName = userMeta.tableName;
    const userTypeCol = userMeta.findColumnWithPropertyName("userType");
    const userTypeColName = userTypeCol?.databaseName || "userType";

    if (dbType === "postgres") {
      const enumRows: Array<{ udt_name: string }> = await queryRunner.query(
        `SELECT udt_name
         FROM information_schema.columns
         WHERE table_schema = current_schema()
           AND table_name = $1
           AND column_name = $2
         LIMIT 1`,
        [userTableName, userTypeColName]
      );

      let enumName = enumRows?.[0]?.udt_name || "";
      if (!enumName) {
        const fallback: Array<{ typname: string }> = await queryRunner.query(
          `SELECT typname FROM pg_type WHERE typname = 'users_usertype_enum' AND typtype = 'e' LIMIT 1`
        );
        enumName = fallback?.[0]?.typname || "";
      }

      if (enumName) {
        // ALTER TYPE ... ADD VALUE IF NOT EXISTS must run outside a transaction block
        // on older PostgreSQL versions; queryRunner is not in a transaction here.
        const safeEnumIdent = enumName.replace(/"/g, '""');
        for (const roleVal of DTH_USER_TYPES) {
          const safeVal = roleVal.replace(/'/g, "''");
          await queryRunner.query(
            `ALTER TYPE "${safeEnumIdent}" ADD VALUE IF NOT EXISTS '${safeVal}'`
          );
        }
      }
    } else if (dbType === "mysql" || dbType === "mariadb") {
      const colInfo: Array<{ COLUMN_TYPE: string }> = await queryRunner.query(
        `SELECT COLUMN_TYPE
         FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME = ?
           AND COLUMN_NAME = ?
         LIMIT 1`,
        [userTableName, userTypeColName]
      );
      const currentType = String(colInfo?.[0]?.COLUMN_TYPE || "");
      const hasAllDthValues = DTH_USER_TYPES.every((v) =>
        currentType.includes(`'${v}'`)
      );
      if (currentType.toLowerCase().startsWith("enum(") && !hasAllDthValues) {
        const allValues = Object.values(UserType)
          .map((v) => `'${v.replace(/'/g, "''")}'`)
          .join(",");
        const defaultVal = UserType.CUSTOMER.replace(/'/g, "''");
        await queryRunner.query(
          `ALTER TABLE \`${userTableName}\` MODIFY COLUMN \`${userTypeColName}\` ENUM(${allValues}) NOT NULL DEFAULT '${defaultVal}'`
        );
      }
    }

    // 2. Create missing DTH tables & add any missing columns directly from EntityMetadata
    let createdCount = 0;
    let addedColumnCount = 0;

    for (const entityClass of DTH_ENTITIES) {
      const metadata = dataSource.getMetadata(entityClass);
      const tableDefinition = Table.create(metadata, dataSource.driver);
      const existingTable = await queryRunner.getTable(metadata.tablePath);

      if (!existingTable) {
        await queryRunner.createTable(tableDefinition, true, true, true);
        createdCount++;
        console.log(`[DB] Created missing DTH table from entity: ${metadata.tableName}`);
        continue;
      }

      for (const expectedCol of tableDefinition.columns) {
        if (!existingTable.findColumnByName(expectedCol.name)) {
          await queryRunner.addColumn(existingTable, expectedCol.clone());
          addedColumnCount++;
          console.log(
            `[DB] Added missing column ${metadata.tableName}.${expectedCol.name} from entity`
          );
        }
      }
    }

    if (createdCount === 0 && addedColumnCount === 0) {
      console.log("[DB] DTH Hub entity schema verified (up to date).");
    } else {
      console.log(
        `[DB] DTH Hub entity schema updated (${createdCount} table(s) created, ${addedColumnCount} column(s) added).`
      );
    }
  } finally {
    await queryRunner.release();
  }
}
