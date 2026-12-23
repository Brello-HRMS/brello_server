import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateClientDto } from './create-client.dto';
import { UpdateClientDto } from './update-client.dto';
import { Status } from '../../../common/enums';

describe('CreateClientDto', () => {
  const check = async (cls: any, body: Record<string, unknown>) =>
    (await validate(plainToInstance(cls, body))).map((e) => e.property);

  it('needs only a name and status', async () => {
    expect(
      await check(CreateClientDto, { name: 'Acme', status: Status.ACTIVE }),
    ).toEqual([]);
  });

  it("accepts '' to clear contact fields on update, but checks a real email", async () => {
    expect(
      await check(UpdateClientDto, {
        poc_name: '',
        poc_email: '',
        poc_phone: '',
        address: '',
      }),
    ).toEqual([]);
    expect(
      await check(CreateClientDto, {
        name: 'Acme',
        status: Status.ACTIVE,
        poc_email: 'not-an-email',
      }),
    ).toEqual(['poc_email']);
  });
});
