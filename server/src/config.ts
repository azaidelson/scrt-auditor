export interface Config {
  port: number;
  databasePath: string;
  isProd: boolean;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    port: env.PORT ? Number(env.PORT) : 3000,
    databasePath: env.DATABASE_PATH ?? "./data/auditor.db",
    isProd: env.NODE_ENV === "production",
  };
}
