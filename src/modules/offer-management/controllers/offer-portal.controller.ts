import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  HttpCode,
  HttpStatus,
  UseInterceptors,
  UploadedFile,
  BadRequestException,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { OfferPortalService } from '../services/offer-portal.service';
import {
  CandidateAcceptDto,
  CandidateRejectDto,
  CandidateRequestChangesDto,
} from '../dto/offer-portal.dto';

/**
 * Public controller — no JWT, no AccessGuard.
 * All endpoints authenticated via access_token in the request body.
 * This is the external-facing Candidate Portal API.
 */
@Controller('offer-portal')
export class OfferPortalController {
  constructor(private readonly portalService: OfferPortalService) {}

  /** Fetch offer data for the candidate portal. Token in URL path. */
  @Get(':token')
  getPortalData(@Param('token') token: string) {
    return this.portalService.getPortalData(token);
  }

  @Post('accept')
  @HttpCode(HttpStatus.OK)
  accept(@Body() dto: CandidateAcceptDto) {
    return this.portalService.accept(dto);
  }

  @Post('reject')
  @HttpCode(HttpStatus.OK)
  reject(@Body() dto: CandidateRejectDto) {
    return this.portalService.reject(dto);
  }

  @Post('request-changes')
  @HttpCode(HttpStatus.OK)
  requestChanges(@Body() dto: CandidateRequestChangesDto) {
    return this.portalService.requestChanges(dto);
  }

  @Post(':token/documents')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 5 * 1024 * 1024 },
      fileFilter: (_req, file, cb) => {
        const ok = /^(application\/pdf|image\/(png|jpeg|jpg|webp))$/i.test(
          file.mimetype,
        );
        cb(
          ok
            ? null
            : new BadRequestException(
                'Only PDF, PNG, JPEG, or WEBP files allowed',
              ),
          ok,
        );
      },
    }),
  )
  async uploadOnboardingDocument(
    @Param('token') token: string,
    @Body('name') name: string,
    @UploadedFile() file: any,
  ) {
    if (!file || (typeof file.size === 'number' && file.size <= 0)) {
      throw new BadRequestException('File is required');
    }
    const cleanName = typeof name === 'string' ? name.trim() : '';
    if (!cleanName || cleanName.length > 120) {
      throw new BadRequestException(
        'Document name is required (max 120 characters)',
      );
    }

    return this.portalService.uploadOnboardingDocument(token, cleanName, file);
  }
}
