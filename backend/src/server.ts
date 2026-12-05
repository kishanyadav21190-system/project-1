import { app } from './app';
import { prisma } from './config/database';
import { env } from './config/env';
import { aiService } from './services/ai.service';
import { attachPracticeWebSocket } from './ws/practiceSocket';

async function connectDatabaseWithRetry(
  maxAttempts = 4,
  delayMs = 2500
): Promise<void> {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await prisma.$connect();
      await prisma.$queryRaw`SELECT 1`;
      return;
    } catch (error) {
      if (attempt === maxAttempts) {
        throw error;
      }
      console.warn(
        `Database connection attempt ${attempt}/${maxAttempts} failed (serverless DB may be waking up). Retrying in ${delayMs / 1000}s...`
      );
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

async function bootstrap() {
  await connectDatabaseWithRetry();

  const server = app.listen(env.PORT, () => {
    console.log(`SkillTwin backend listening on http://localhost:${env.PORT}`);
  });

  attachPracticeWebSocket(server);

  const shutdown = async (signal: string) => {
    console.log(`Received ${signal}. Shutting down gracefully...`);
    aiService.shutdown();
    server.close(async () => {
      await prisma.$disconnect();
      process.exit(0);
    });
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

bootstrap().catch((error) => {
  console.error('Failed to start SkillTwin backend:', error);
  process.exit(1);
});
