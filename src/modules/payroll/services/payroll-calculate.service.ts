import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';
import { PayrollRunStatus } from '../enums/payroll.enum';
import { PayrollRunService } from './payroll-run.service';
import {
  PayrollPreparationService,
  PrepareSummary,
} from './payroll-preparation.service';
import { PayrollProcessingService } from './payroll-processing.service';

export type ProcessRunResult = Awaited<
  ReturnType<PayrollProcessingService['process']>
>;

export interface CalculateRunResult extends ProcessRunResult {
  /** Roster summary when the run was a draft and got prepared first; else null. */
  prepared: PrepareSummary | null;
}

/**
 * "Calculate payroll" in one call: a Draft run is prepared (roster,
 * attendance and salary snapshot) and then processed; a calculated run is
 * simply processed again.
 *
 * The two steps are not wrapped in one DB transaction: each is idempotent,
 * and large runs are processed by the background worker, which can't share
 * the request's transaction. Every check that can reject the run (locked,
 * already processing, pending attendance corrections) runs before anything
 * is written, so a rejected calculate leaves the run untouched. If processing
 * fails after a successful prepare, the run stays a Draft with a fresh roster
 * and calculating again is safe.
 */
@Injectable()
export class PayrollCalculateService {
  constructor(
    private readonly runService: PayrollRunService,
    private readonly preparation: PayrollPreparationService,
    private readonly processing: PayrollProcessingService,
  ) {}

  async calculate(
    user: LoggedInUser,
    runId: string,
  ): Promise<CalculateRunResult> {
    const run = await this.runService.getRun(user, runId);

    if (run.run_status === PayrollRunStatus.LOCKED) {
      throw new ConflictException(
        'Payroll run is locked and cannot be changed.',
      );
    }
    if (run.run_status === PayrollRunStatus.PROCESSING) {
      throw new ConflictException(
        'Payroll run is already being processed. Please wait for it to finish.',
      );
    }

    await this.processing.assertNoPendingCorrections(user, run);

    let prepared: PrepareSummary | null = null;
    if (run.run_status === PayrollRunStatus.DRAFT) {
      prepared = await this.preparation.prepare(user, runId);
      if (prepared.total_employees === 0) {
        throw new BadRequestException(
          'No eligible employees found for this pay period.',
        );
      }
    }

    const processed = await this.processing.process(user, runId);
    return { ...processed, prepared };
  }
}
