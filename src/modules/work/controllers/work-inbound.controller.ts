import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  Post,
} from '@nestjs/common';
import { WorkExtrasService } from '../services/work-extras.service';
import { InboundEmailTicketDto } from '../dto/work.dto';

/**
 * Public email-to-ticket webhook. It has no JWT: the caller is the mail
 * provider, and the secret per-project token in the URL is the credential.
 * Kept apart from WorkController so that controller's guards don't apply.
 */
@Controller('work')
export class WorkInboundController {
  constructor(private readonly extrasService: WorkExtrasService) {}

  @Post('inbound-email/:projectToken')
  @HttpCode(HttpStatus.CREATED)
  inboundEmail(
    @Param('projectToken') projectToken: string,
    @Body() dto: InboundEmailTicketDto,
  ) {
    return this.extrasService.createTicketFromInboundEmail(projectToken, dto);
  }
}
