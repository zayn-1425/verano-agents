import pg from "pg";

/**
 * Connects to the Verano portal's Postgres (Supabase) with a READ-ONLY role.
 * The only write the agents make is to agent_runs (see sql/setup.sql).
 * AGENTS_DATABASE_URL must be the read-only role's connection string, never the owner's.
 */
let pool;
export function db() {
  if (!pool) {
    const url = process.env.AGENTS_DATABASE_URL;
    if (!url) throw new Error("AGENTS_DATABASE_URL is not set");
    pool = new pg.Pool({ connectionString: url, max: 3, ssl: { rejectUnauthorized: false } });
  }
  return pool;
}

export async function q(text, params = []) {
  const res = await db().query(text, params);
  return res.rows;
}
