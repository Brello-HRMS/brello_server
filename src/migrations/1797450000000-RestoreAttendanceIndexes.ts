import { MigrationInterface, QueryRunner } from 'typeorm';
import { AddAttendanceHotPathIndexes1797430000000 } from './1797430000000-AddAttendanceHotPathIndexes';

/**
 * Puts back the indexes of AddAttendanceHotPathIndexes, which were missing on
 * uat although that migration had run. Schema auto-sync drops indexes the
 * entities don't declare. Every statement skips an index that already exists.
 */
export class RestoreAttendanceIndexes1797450000000 implements MigrationInterface {
  name = 'RestoreAttendanceIndexes1797450000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // These tables take check-ins: give up rather than queue behind a lock.
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);
    await new AddAttendanceHotPathIndexes1797430000000().up(queryRunner);
  }

  public async down(): Promise<void> {
    // The indexes belong to AddAttendanceHotPathIndexes, whose down drops them.
  }
}
