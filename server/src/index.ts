import http from 'http';
import { createApp } from './app';
import { connectDB, disconnectDB } from './config/db';
import { env } from './config/env';
import { sweepPendingDisputeIntents } from './services/dispute.service';
import { startSlaSchedulerInterval, stopSlaSchedulerInterval } from './services/scheduler.service';
import { initSocketIO } from './sockets';

async function bootstrap() {
  await connectDB();
  console.log('[ProofChain] Connected to MongoDB');

  await sweepPendingDisputeIntents().catch((err) => {
    console.warn('[ProofChain] Startup intent sweep warning:', err);
  });

  const app = createApp();
  const server = http.createServer(app);
  initSocketIO(server);

  server.listen(env.PORT, () => {
    console.log(`[ProofChain] API server listening on http://localhost:${env.PORT}/api/v1`);
    startSlaSchedulerInterval();
  });

  const shutdown = async (signal: string) => {
    console.log(`[ProofChain] ${signal} received, shutting down gracefully...`);
    stopSlaSchedulerInterval();
    server.close(async () => {
      await disconnectDB();
      process.exit(0);
    });
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

bootstrap().catch((err) => {
  console.error('[ProofChain] Fatal startup error:', err);
  process.exit(1);
});
