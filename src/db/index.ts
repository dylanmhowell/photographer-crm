import { neon } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-http";
import * as schema from "./schema";

type DrizzleDb = ReturnType<typeof buildDb>;

function buildDb(databaseUrl: string) {
  const sql = neon(databaseUrl);
  return drizzle(sql, { schema });
}

const dbCache = new Map<string, DrizzleDb>();

export function createDb(databaseUrl: string): DrizzleDb {
  let cached = dbCache.get(databaseUrl);
  if (!cached) {
    if (dbCache.size >= 8) dbCache.clear();
    cached = buildDb(databaseUrl);
    dbCache.set(databaseUrl, cached);
  }
  return cached;
}

export type Db = DrizzleDb;

export function getDatabaseUrl(env: { DATABASE_URL?: string } = process.env): string {
  const url = env.DATABASE_URL;
  if (!url) {
    throw new Error("DATABASE_URL is not set");
  }
  return url;
}
