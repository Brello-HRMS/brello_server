import { ClientErrorController } from './client-error.controller';
import * as errorLog from '../../common/logging/error-log';

describe('ClientErrorController', () => {
  it('logs the browser error without the query string', () => {
    const spy = jest
      .spyOn(errorLog, 'writeErrorLog')
      .mockImplementation(() => undefined);
    new ClientErrorController().report(
      {
        app: 'webapp',
        message: 'Cannot read properties of undefined',
        url: '/payroll/run?token=secret',
        requestId: 'req-12345678',
      },
      { header: () => 'Mozilla/5.0' } as any,
    );
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'client_error',
        app: 'webapp',
        url: '/payroll/run',
        requestId: 'req-12345678',
        userAgent: 'Mozilla/5.0',
      }),
    );
    spy.mockRestore();
  });
});
