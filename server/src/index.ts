import http from 'http';
import { createApp } from './app';
import { connectDB, disconnectDB } from './config/db';
import { env } from './config/env';
import { logger } from './config/logger';
import { validateProductionBootGuards } from './config/prodGuards';
import { sweepPendingDisputeIntents } from './services/dispute.service';
import {
  releaseProcessLeasesOnShutdown,
  startSlaSchedulerInterval,
  stopSlaSchedulerInterval,
} from './services/scheduler.service';
import { initSocketIO } from './sockets';

async function bootstrap() {
  validateProductionBootGuards();
  await connectDB();
  logger.info('Connected to MongoDB');

  await sweepPendingDisputeIntents().catch((err) => {
    logger.warn({ err }, 'Startup intent sweep warning');
  });

  const app = createApp();
  const server = http.createServer(app);
  const io = initSocketIO(server);

  server.listen(env.PORT, () => {
    logger.info({ port: env.PORT }, 'ProofChain API server listening');
    startSlaSchedulerInterval();
  });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Shutdown signal received, stopping intake and draining connections');
    stopSlaSchedulerInterval();

    const forceTimer = setTimeout(() => {
      logger.error('Graceful shutdown timeout reached; forcing exit');
      process.exit(1);
    }, 10_000);
    forceTimer.unref();

    await releaseProcessLeasesOnShutdown().catch((err) => {
      logger.warn({ err }, 'Failed releasing distributed locks on shutdown');
    });

    await new Promise<void>((resolve) => {
      void io.close(() => resolve());
    });

    server.close(async () => {
      await disconnectDB();
      clearTimeout(forceTimer);
      logger.info('Shutdown complete');
      process.exit(0);
    });
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

bootstrap().catch((err) => {
  logger.error({ err }, 'Fatal startup error');
  process.exit(1);
});
