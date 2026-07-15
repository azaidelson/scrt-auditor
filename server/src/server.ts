import { loadConfig } from "./config.js";
import { openDb, getOrCreateJwtSecret } from "./db.js";
import { buildApp } from "./app.js";

const config = loadConfig();
const db = openDb(config.databasePath);
const app = buildApp({
  db,
  jwtSecret: getOrCreateJwtSecret(db),
  isProd: config.isProd,
  webDist: process.env.WEB_DIST ?? "../web/dist",
});

app
  .listen({ port: config.port, host: "0.0.0.0" })
  .then((addr) => app.log.info?.(`listening on ${addr}`))
  .catch((err) => {
    app.log.error(err);
    process.exit(1);
  });
