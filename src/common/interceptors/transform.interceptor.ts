import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';

/**
 * Standardized API response envelope for all endpoints.
 */
export interface Response<T> {
  success: boolean;
  data: T;
  message?: string;
  timestamp: string;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof Date) &&
    !Buffer.isBuffer(value)
  );
}

/**
 * Global interceptor that normalizes all controller responses into a
 * single consistent `{ success, data, message?, timestamp }` envelope
 * without double-wrapping already-enveloped payloads.
 */
@Injectable()
export class TransformInterceptor<T> implements NestInterceptor<
  T,
  Response<T>
> {
  intercept(
    _context: ExecutionContext,
    next: CallHandler,
  ): Observable<Response<T>> {
    return next.handle().pipe(
      map((payload) => {
        const timestamp = new Date().toISOString();

        if (isPlainRecord(payload)) {
          const message =
            typeof payload.message === 'string' ? payload.message : undefined;

          // Already an envelope ({ success: boolean, data: ... }) — avoid double-wrapping
          if (typeof payload.success === 'boolean' && 'data' in payload) {
            return {
              success: payload.success,
              data: (payload.data ?? null) as T,
              ...(message ? { message } : {}),
              timestamp:
                typeof payload.timestamp === 'string'
                  ? payload.timestamp
                  : timestamp,
            };
          }

          const success =
            typeof payload.success === 'boolean' ? payload.success : true;

          return {
            success,
            data: payload as unknown as T,
            ...(message ? { message } : {}),
            timestamp,
          };
        }

        return {
          success: true,
          data: (payload === undefined ? null : payload) as T,
          timestamp,
        };
      }),
    );
  }
}
