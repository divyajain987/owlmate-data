import { createApp } from './app.js';
import { config } from './config.js';
import { createPool } from './db.js';
import { ServiceVerifier } from './service-auth.js';

const db = createPool(config.databaseUrl, config.poolMax);
const verifier = await ServiceVerifier.fromEnv();
const server = createApp(db, verifier).listen(config.port, () => {
  console.log(JSON.stringify({ level: 'info', msg: 'owlmate-data listening', port: config.port, trusts: verifier.trustedServices }));
});

// Drain in-flight requests on shutdown so rolling deploys drop nothing.
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    server.close(() => {
      void db.end().then(() => process.exit(0));
    });
  });
}
