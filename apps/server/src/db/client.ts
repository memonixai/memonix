import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { Pool } from "pg";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite/vector";
import { config } from "../config.js";

export interface QueryResult<T = Record<string, unknown>> {
  rows: T[];
  rowCount: number;
}

export interface DbClient {
  readonly driver: "postgres" | "pglite";
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<QueryResult<T>>;
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

let singletonDb: DbClient | null = null;

export async function createDbClient(override?: {
  databaseUrl?: string;
  pgliteDataDir?: string;
}): Promise<DbClient> {
  const databaseUrl = override?.databaseUrl ?? config.databaseUrl;

  if (databaseUrl && !databaseUrl.startsWith("pglite://")) {
    const pool = new Pool({ connectionString: databaseUrl });
    return {
      driver: "postgres",
      async query<T = Record<string, unknown>>(sql: string, params?: unknown[]) {
        const res = await pool.query(sql, params);
        return { rows: res.rows as T[], rowCount: res.rowCount ?? res.rows.length };
      },
      async exec(sql: string) {
        await pool.query(sql);
      },
      async close() {
        await pool.end();
      },
    };
  }

  const dataDir =
    override?.pgliteDataDir ??
    (databaseUrl.startsWith("pglite://")
      ? databaseUrl.replace("pglite://", "")
      : config.pgliteDataDir);

  let pg: PGlite;
  if (dataDir === "memory" || dataDir === ":memory:" || dataDir === "memory://") {
    pg = new PGlite({ extensions: { vector } });
  } else {
    const absPath = resolve(process.cwd(), dataDir);
    mkdirSync(dirname(absPath), { recursive: true });
    pg = new PGlite(absPath, { extensions: { vector } });
  }
  await pg.waitReady;

  return {
    driver: "pglite",
    async query<T = Record<string, unknown>>(sql: string, params?: unknown[]) {
      const res = await pg.query<T>(sql, params);
      return { rows: res.rows, rowCount: res.affectedRows ?? res.rows.length };
    },
    async exec(sql: string) {
      await pg.exec(sql);
    },
    async close() {
      await pg.close();
    },
  };
}

export async function getDb(): Promise<DbClient> {
  if (!singletonDb) {
    singletonDb = await createDbClient();
  }
  return singletonDb;
}

export function setDbForTesting(client: DbClient | null): void {
  singletonDb = client;
}
