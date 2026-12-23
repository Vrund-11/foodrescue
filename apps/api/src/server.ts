import { loadDotEnvFile, loadEnv } from '@foodrescue/config';
import { buildApp } from './app.js';
import { registerDomainModules } from './core-modules.js';

async function main(): Promise<void> {
  loadDotEnvFile();
  const env = loadEnv();
  const { app, closeDeps } = await buildApp({
    env,
    registerModules: registerDomainModules,
  });

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, 'Shutting down FoodRescue API');
    try {
      await app.close();
      await closeDeps();
    } catch (err) {
      app.log.error({ err }, 'Error during shutdown');
    } finally {
      process.exit(0);
    }
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await app.listen({ port: env.PORT, host: env.HOST });
}

main().catch((err) => {
  console.error('Failed to start FoodRescue API:', err);
  process.exit(1);
});
