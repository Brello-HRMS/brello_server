import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { JwtAuthGuard } from '../../../core/guards/jwt-auth.guard';
import { LoggedInUser } from '../../../common/decorators/logged-in-user.decorator';
import type { LoggedInUser as LoggedInUserInterface } from '../../auth/interfaces/logged-in-user.interface';
import { AssistantChatDto } from '../dto/assistant-chat.dto';
import { AssistantService } from '../services/assistant.service';

@Controller('assistant')
@UseGuards(JwtAuthGuard)
export class AssistantController {
  constructor(private readonly assistantService: AssistantService) {}

  @Post('chat')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  chat(
    @LoggedInUser() user: LoggedInUserInterface,
    @Body() dto: AssistantChatDto,
  ) {
    return this.assistantService.chat(user, dto.message, dto.conversationId);
  }

  @Post('confirm/:actionId')
  @HttpCode(HttpStatus.OK)
  confirm(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('actionId', ParseUUIDPipe) actionId: string,
  ) {
    return this.assistantService.confirmAction(user, actionId);
  }

  @Post('cancel/:actionId')
  @HttpCode(HttpStatus.OK)
  cancel(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('actionId', ParseUUIDPipe) actionId: string,
  ) {
    return this.assistantService.cancelAction(user, actionId);
  }
}
