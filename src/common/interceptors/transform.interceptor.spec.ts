import { ForbiddenException } from '@nestjs/common';
import { lastValueFrom, of } from 'rxjs';
import { TransformInterceptor } from './transform.interceptor';
import { HttpExceptionFilter } from '../filters/http-exception.filter';

describe('TransformInterceptor & HttpExceptionFilter', () => {
  it('wraps plain objects and arrays in a consistent envelope', async () => {
    const interceptor = new TransformInterceptor();
    const res = await lastValueFrom(
      interceptor.intercept({} as any, { handle: () => of({ id: '1' }) }),
    );
    expect(res.success).toBe(true);
    expect(res.data).toEqual({ id: '1' });
    expect(typeof res.timestamp).toBe('string');
  });

  it('normalizes undefined payloads to data: null', async () => {
    const interceptor = new TransformInterceptor();
    const res = await lastValueFrom(
      interceptor.intercept({} as any, { handle: () => of(undefined) }),
    );
    expect(res.success).toBe(true);
    expect(res.data).toBeNull();
  });

  it('does not double-wrap already-enveloped { success, data, message } responses', async () => {
    const interceptor = new TransformInterceptor();
    const res = await lastValueFrom(
      interceptor.intercept({} as any, {
        handle: () =>
          of({ success: true, data: { count: 3 }, message: 'Loaded' }),
      }),
    );
    expect(res.success).toBe(true);
    expect(res.data).toEqual({ count: 3 });
    expect(res.message).toBe('Loaded');
  });

  it('hoists top-level message and preserves explicit success: false', async () => {
    const interceptor = new TransformInterceptor();
    const res = await lastValueFrom(
      interceptor.intercept({} as any, {
        handle: () => of({ success: false, message: 'Partial failure' }),
      }),
    );
    expect(res.success).toBe(false);
    expect(res.message).toBe('Partial failure');
  });

  it('formats errors with success: false, data: null, and custom errorCode', () => {
    const filter = new HttpExceptionFilter();
    const json = jest.fn();
    const status = jest.fn().mockReturnValue({ json });
    const host = {
      switchToHttp: () => ({
        getResponse: () => ({ status }),
        getRequest: () => ({ url: '/api/v1/billing/plans' }),
      }),
    } as any;

    filter.catch(
      new ForbiddenException({
        message: 'Subscription expired',
        errorCode: 'SUBSCRIPTION_EXPIRED',
      }),
      host,
    );

    expect(status).toHaveBeenCalledWith(403);
    expect(json).toHaveBeenCalledWith(
      expect.objectContaining({
        success: false,
        data: null,
        statusCode: 403,
        path: '/api/v1/billing/plans',
        message: 'Subscription expired',
        errorCode: 'SUBSCRIPTION_EXPIRED',
      }),
    );
  });
});
