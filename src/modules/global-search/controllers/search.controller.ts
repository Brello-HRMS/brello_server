import {
  Controller,
  Delete,
  Get,
  Post,
  Body,
  Param,
  ParseUUIDPipe,
  Query,
  HttpCode,
  UseGuards,
} from '@nestjs/common';

import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { LoggedInUser } from '../../../common/decorators/logged-in-user.decorator';
import type { LoggedInUser as LoggedInUserInterface } from '../../auth/interfaces/logged-in-user.interface';
import { SearchQueryDto, SaveRecentSearchDto } from '../dto';
import { SearchQueryService } from '../services/search-query.service';

@Controller('search')
@UseGuards(JwtAuthGuard)
export class SearchController {
  constructor(private readonly searchQueryService: SearchQueryService) {}

  @Get()
  async search(
    @Query() query: SearchQueryDto,
    @LoggedInUser() user: LoggedInUserInterface,
  ) {
    return this.searchQueryService.search(query.q ?? '', user, {
      module: query.module,
      limit: query.limit,
    });
  }

  @Get('recent')
  async getRecentSearches(@LoggedInUser() user: LoggedInUserInterface) {
    return this.searchQueryService.getRecentSearches(user);
  }

  @Post('recent')
  @HttpCode(201)
  async saveRecentSearch(
    @Body() dto: SaveRecentSearchDto,
    @LoggedInUser() user: LoggedInUserInterface,
  ) {
    return this.searchQueryService.saveRecentSearch(dto, user);
  }

  @Delete('recent')
  @HttpCode(204)
  async clearRecentSearches(@LoggedInUser() user: LoggedInUserInterface) {
    return this.searchQueryService.clearRecentSearches(user);
  }

  @Delete('recent/:id')
  @HttpCode(204)
  async deleteRecentSearch(
    @Param('id', ParseUUIDPipe) id: string,
    @LoggedInUser() user: LoggedInUserInterface,
  ) {
    return this.searchQueryService.deleteRecentSearch(id, user);
  }
}
