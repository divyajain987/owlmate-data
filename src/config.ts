function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable ${name}`);
  return value;
}

export const config = {
  port: Number(process.env.PORT ?? 8081),
  databaseUrl: required('DATABASE_URL'),
  poolMax: Number(process.env.PG_POOL_MAX ?? 10),
};
