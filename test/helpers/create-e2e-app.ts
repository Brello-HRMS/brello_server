import { INestApplication, ValidationPipe } from '@nestjs/common';
import { TestingModule } from '@nestjs/testing';
import { App } from 'supertest/types';
import { HttpExceptionFilter } from '../../src/common/filters/http-exception.filter';
import { LoggedInUserInterceptor } from '../../src/common/interceptors/logged-in-user.interceptor';
import { TransformInterceptor } from '../../src/common/interceptors/transform.interceptor';

/**
 * Configures a NestJS TestingModule HTTP app with the same global prefix,
 * validation pipe, exception filter, and interceptors used in src/main.ts.
 */
export async function initHttpE2eApp(
  moduleFixture: TestingModule,
): Promise<INestApplication<App>> {
  const app = moduleFixture.createNestApplication<INestApplication<App>>();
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
  app.useGlobalFilters(new HttpExceptionFilter());
  app.useGlobalInterceptors(
    new LoggedInUserInterceptor(),
    new TransformInterceptor(),
  );
  app.setGlobalPrefix('api/v1');
  await app.init();
  return app;
}
