import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { AppModule } from './app.module.js';
import { getCorsOrigins, getHost, getPort, isTrustProxy } from './config/env.js';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true }); // rawBody: WhatsApp signature check

  // Behind a reverse proxy (production) the real client IP is needed for rate limiting.
  if (isTrustProxy()) app.set('trust proxy', 1);

  app.use(helmet());
  app.use(cookieParser());
  app.enableCors({ origin: getCorsOrigins(), credentials: true });
  app.enableShutdownHooks();

  // LISTEN_HOST unset = all addresses (local development). Production sets 127.0.0.1 so port 3000 is not public.
  const host = getHost();
  await (host ? app.listen(getPort(), host) : app.listen(getPort()));
}
await bootstrap();
