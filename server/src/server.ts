import { mkdirSync } from "node:fs";
import { loadConfig } from "./config.js";
import { openDb, getOrCreateJwtSecret } from "./db.js";
import { buildApp } from "./app.js";
import { AuditWorker } from "./audit/worker.js";
import { buildShim } from "./audit/shim.js";

async function main() {
  const config = loadConfig();
  const db = openDb(config.databasePath);

  const workDir = process.env.WORK_DIR ?? "/tmp/scrt-audits";
  mkdirSync(workDir, { recursive: true });
  const worker = new AuditWorker({ db, workDir });

  const shim = buildShim({
    litellmBaseUrl: process.env.LITELLM_BASE_URL ?? "http://litellm:4000",
    getJobKey: () => worker.getCurrentJobKey(),
  });
  const shimAddr = await shim.listen({ port: Number(process.env.SHIM_PORT ?? 0), host: "127.0.0.1" });
  // Route the Agent SDK's model calls through the shim so the real API key never
  // reaches the SDK process directly.
  process.env.ANTHROPIC_BASE_URL = shimAddr;

  const app = buildApp({
    db,
    jwtSecret: getOrCreateJwtSecret(db),
    isProd: config.isProd,
    webDist: process.env.WEB_DIST ?? "../web/dist",
    worker,
  });

  app
    .listen({ port: config.port, host: "0.0.0.0" })
    .then((addr) => app.log.info?.(`listening on ${addr}`))
    .catch((err) => {
      app.log.error(err);
      process.exit(1);
    });
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err);
  process.exit(1);
});
