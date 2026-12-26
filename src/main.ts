import cluster from 'node:cluster';
import { randomUUID, timingSafeEqual } from 'crypto';
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import type { Request, Response, NextFunction } from 'express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { HttpExceptionFilter } from './common/filters/http-exception.filter';
import { TransformInterceptor } from './common/interceptors/transform.interceptor';
import { writeErrorLog } from './common/logging/error-log';
import { ConfigService } from '@nestjs/config';
import { createBullBoard } from '@bull-board/api';
import { BullMQAdapter } from '@bull-board/api/bullMQAdapter';
import { ExpressAdapter } from '@bull-board/express';
import { Queue } from 'bullmq';
import { QUEUE_TOKENS } from './modules/queue/queue.constants';

// Bootstrap Application - Initializes and configures the NestJS application
// Errors outside any request (a timer, a queue callback) would otherwise be
// lost or crash the process without a searchable log line.
process.on('unhandledRejection', (reason) => {
  writeErrorLog({
    type: 'process_error',
    message: `Unhandled promise rejection: ${reason instanceof Error ? reason.message : String(reason)}`,
    stack: reason instanceof Error ? reason.stack : undefined,
  });
});
process.on('uncaughtException', (err) => {
  writeErrorLog({
    type: 'process_error',
    message: `Uncaught exception: ${err.message}`,
    stack: err.stack,
  });
  // State is unknown after an uncaught exception: exit and let Docker or the
  // cluster primary restart this process.
  process.exit(1);
});

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { rawBody: true });

  // Security headers (allow cross-origin asset loading from separate S3/CDN web origin)
  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    }),
  );

  // Cookie parser — required for reading HttpOnly refresh token cookies
  app.use(cookieParser());

  // Every request gets an id (kept from X-Request-Id when a proxy sets one).
  // It is returned in the X-Request-Id header and in error responses, and is
  // written to every error log line, so a reported error can be found.
  app.use((req: Request, res: Response, next: NextFunction) => {
    const incoming = req.header('x-request-id');
    const id =
      incoming && /^[\w.-]{8,64}$/.test(incoming) ? incoming : randomUUID();
    (req as Request & { requestId?: string }).requestId = id;
    res.setHeader('X-Request-Id', id);
    next();
  });

  const config: ConfigService = app.get(ConfigService);
  const isProduction =
    config.get<string>('NODE_ENV') === 'production' ||
    process.env.NODE_ENV === 'production';
  const rawCorsOrigins =
    process.env.CORS_ORIGINS ||
    config.get<string[] | string>('http.corsOrigins') ||
    config.get<string>('billing.FRONTEND_URL');
  const parsedOrigins = Array.isArray(rawCorsOrigins)
    ? rawCorsOrigins.map((o) => o.trim().replace(/\/+$/, '')).filter(Boolean)
    : typeof rawCorsOrigins === 'string' && rawCorsOrigins.trim()
      ? rawCorsOrigins
          .split(',')
          .map((o) => o.trim().replace(/\/+$/, ''))
          .filter(Boolean)
      : undefined;

  // Enable CORS with credentials (fail closed in production when unconfigured)
  app.enableCors({
    origin: parsedOrigins?.length ? parsedOrigins : isProduction ? false : true,
    credentials: true,
    exposedHeaders: ['X-Request-Id'],
  });

  // Global validation pipe
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
      transformOptions: {
        enableImplicitConversion: true,
      },
    }),
  );

  // Global exception filter for consistent error responses
  app.useGlobalFilters(new HttpExceptionFilter());

  // Global transform interceptor for consistent success responses
  app.useGlobalInterceptors(new TransformInterceptor());

  // Set global API prefix from YAML properties
  const apiPrefix = config.get<string>('http.apiPrefix', 'api/v1');
  app.setGlobalPrefix(apiPrefix);

  // BullBoard dashboard — exposes job payloads (emails, notification content),
  // gated behind HTTP Basic Auth in every environment.
  const bullBoardUser = config.get<string>('bullBoard.username');
  const bullBoardPassword = config.get<string>('bullBoard.password');
  app.use(
    '/admin/queues',
    (req: Request, res: Response, next: NextFunction) => {
      const header = req.headers.authorization;
      const [scheme, encoded] = header?.split(' ') ?? [];
      const [user, password] =
        scheme === 'Basic' && encoded
          ? Buffer.from(encoded, 'base64').toString('utf8').split(':')
          : [];

      const safeEq = (a?: string, b?: string) => {
        if (!a || !b) return false;
        const bufA = Buffer.from(a);
        const bufB = Buffer.from(b);
        return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
      };

      if (
        bullBoardUser &&
        bullBoardPassword &&
        safeEq(user, bullBoardUser) &&
        safeEq(password, bullBoardPassword)
      ) {
        return next();
      }

      res.set('WWW-Authenticate', 'Basic realm="BullBoard"');
      res.status(401).send('Authentication required');
    },
  );

  const serverAdapter = new ExpressAdapter();
  serverAdapter.setBasePath('/admin/queues');
  createBullBoard({
    queues: [
      new BullMQAdapter(app.get<Queue>(QUEUE_TOKENS.EMAIL)),
      new BullMQAdapter(app.get<Queue>(QUEUE_TOKENS.EMAIL_DLQ)),
      new BullMQAdapter(app.get<Queue>(QUEUE_TOKENS.IN_APP)),
      new BullMQAdapter(app.get<Queue>(QUEUE_TOKENS.IN_APP_DLQ)),
      new BullMQAdapter(app.get<Queue>(QUEUE_TOKENS.PUSH)),
      new BullMQAdapter(app.get<Queue>(QUEUE_TOKENS.PUSH_DLQ)),
    ],
    serverAdapter,
  });
  app.use('/admin/queues', serverAdapter.getRouter());

  const PORT: number | undefined = config.get<number>('http.port');

  await app.listen(PORT ?? 8000);
  console.log(`
  🚀 Application is running on: http://localhost:${PORT}
  📊 BullBoard: http://localhost:${PORT}/admin/queues
  `);
}

/**
 * Opt-in multi-process mode. With WEB_CONCURRENCY > 1 the primary process
 * forks that many API workers sharing the port (Node cluster) and restarts
 * any that die. Unset or 1 runs a single process exactly as before.
 *
 * Safe because scheduled jobs claim each run through a Redis lock
 * (@RunOnce), rate limits are counted in Redis, and in-memory caches are
 * cleared on every worker through the Redis cache bus.
 */
function startCluster(workers: number): void {
  let shuttingDown = false;
  const recentExits: number[] = [];

  const fork = () => cluster.fork();

  // Start one worker first so start-up work (e.g. index or seed checks) is
  // not run by every worker at once; the rest follow once it is listening.
  // (If the first one dies before listening, its replacement triggers this.)
  fork();
  cluster.once('listening', () => {
    for (let i = 1; i < workers; i++) fork();
  });

  cluster.on('exit', (worker, code, signal) => {
    if (shuttingDown) return;
    const now = Date.now();
    recentExits.push(now);
    while (recentExits.length && now - recentExits[0] > 60_000) {
      recentExits.shift();
    }
    // Back off when workers keep crashing (e.g. the database is down).
    const delay = recentExits.length > 5 ? 10_000 : 1_000;
    console.error(
      `API worker ${worker.process.pid} exited (${signal ?? code}); restarting in ${delay / 1000}s`,
    );
    setTimeout(() => {
      if (!shuttingDown) fork();
    }, delay);
  });

  const shutdown = (sig: NodeJS.Signals) => {
    if (shuttingDown) return;
    shuttingDown = true;
    for (const w of Object.values(cluster.workers ?? {})) w?.kill(sig);
    const deadline = setTimeout(() => process.exit(0), 10_000);
    deadline.unref();
    cluster.on('exit', () => {
      if (Object.keys(cluster.workers ?? {}).length === 0) process.exit(0);
    });
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  console.log(`API primary ${process.pid}: starting ${workers} workers`);
}

const WEB_CONCURRENCY = Math.max(
  1,
  Math.floor(Number(process.env.WEB_CONCURRENCY ?? 1)) || 1,
);

if (WEB_CONCURRENCY > 1 && cluster.isPrimary) {
  startCluster(WEB_CONCURRENCY);
} else {
  void bootstrap();
}
