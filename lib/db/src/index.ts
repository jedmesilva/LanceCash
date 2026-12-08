import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema";

const { Pool } = pg;

export const hasDatabaseUrl = Boolean(process.env.DATABASE_URL?.trim());

function createMockPool(): pg.Pool {
  const mockClient = {
    query: async () => ({ rows: [] }),
    release: () => {},
  };
  return new Proxy({} as pg.Pool, {
    get(_target, prop) {
      if (prop === "query") return async () => ({ rows: [] });
      if (prop === "connect") return async () => mockClient;
      if (prop === "end") return async () => {};
      if (prop === "on") return () => mockClient;
      return () => undefined;
    },
  });
}

function createMockDb(): NodePgDatabase<typeof schema> {
  const noOp = {
    findMany: async () => [],
    findFirst: async () => null,
    findUnique: async () => null,
    create: async (d: { data?: unknown }) => d?.data ?? {},
    update: async (d: { data?: unknown }) => d?.data ?? {},
    delete: async () => ({}),
  };
  return new Proxy({} as NodePgDatabase<typeof schema>, {
    get(_target, prop) {
      if (prop === "query") return new Proxy({}, { get: () => noOp });
      if (prop === "transaction") return async (fn: (tx: unknown) => Promise<unknown>) => fn(createMockDb());
      return async () => [];
    },
  });
}

let pool: pg.Pool;
let db: NodePgDatabase<typeof schema>;

if (hasDatabaseUrl) {
  try {
    pool = new Pool({ connectionString: process.env.DATABASE_URL });
    db = drizzle(pool, { schema });
  } catch {
    console.warn("[AI Studio] Database connection failed — using mock");
    pool = createMockPool();
    db = createMockDb();
  }
} else {
  console.warn("[AI Studio] DATABASE_URL not set — using in-memory store");
  pool = createMockPool();
  db = createMockDb();
}

export { pool, db };
export * from "./schema";
