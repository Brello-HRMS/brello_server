import { Status } from '../../../common/enums';
import { UserRoleMapRepository } from './user-role-map.repository';

describe('UserRoleMapRepository listing', () => {
  it('leaves deleted employees off the access list', () => {
    const qb: any = {};
    for (const m of ['leftJoinAndSelect', 'where']) {
      qb[m] = jest.fn(() => qb);
    }
    const repo = new UserRoleMapRepository({
      createQueryBuilder: jest.fn(() => qb),
    } as any);

    repo.getListingQueryBuilder('urm');

    expect(qb.where).toHaveBeenCalledWith('user.status <> :deletedStatus', {
      deletedStatus: Status.DELETED,
    });
  });
});
