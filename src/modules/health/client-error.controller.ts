import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import type { Request } from 'express';
import { writeErrorLog } from '../../common/logging/error-log';
import { ClientErrorDto } from './dto/client-error.dto';

/**
 * POST /client-errors: the web and admin apps report browser errors here, so
 * they land in the same error log as server errors. No sign-in (errors on
 * the sign-in page count too); limited per IP so it can't flood the log.
 */
@Controller('client-errors')
@UseGuards(ThrottlerGuard)
export class ClientErrorController {
  @Post()
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  report(@Body() dto: ClientErrorDto, @Req() req: Request): void {
    writeErrorLog({
      type: 'client_error',
      app: dto.app,
      message: dto.message,
      stack: dto.stack,
      url: dto.url?.split('?')[0],
      release: dto.release,
      requestId: dto.requestId,
      userAgent: req.header('user-agent')?.slice(0, 300),
    });
  }
}
