function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable ${name}`);
  return value;
}

/**
 * Either DATABASE_URL, or the standard libpq variables (PGHOST, PGPORT, PGDATABASE,
 * PGUSER, PGPASSWORD, PGSSLMODE), which is how secrets are injected on AWS ECS.
 */
function databaseUrl(): string | undefined {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  required('PGHOST');
  return undefined;
}

export const config = {
  port: Number(process.env.PORT ?? 8081),
  databaseUrl: databaseUrl(),
  poolMax: Number(process.env.PG_POOL_MAX ?? 10),
};
