import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';
import { ZodValidationPipe } from './zod-validation.pipe';

describe('ZodValidationPipe', () => {
  const schema = z
    .object({
      name: z.string().trim().min(2),
      count: z.coerce.number().int().min(1).max(10).optional(),
    })
    .strict();

  const pipe = new ZodValidationPipe(schema);

  it('parses, trims, and coerces valid payloads', () => {
    const result = pipe.transform(
      { name: '  Alice  ', count: '5' },
      { type: 'body' },
    );
    expect(result).toEqual({ name: 'Alice', count: 5 });
  });

  it('throws BadRequestException with formatted messages for invalid payloads or unknown keys', () => {
    try {
      pipe.transform({ name: ' ', count: 99, extra: true }, { type: 'body' });
      fail('Expected BadRequestException');
    } catch (err) {
      expect(err).toBeInstanceOf(BadRequestException);
      const res = (err as BadRequestException).getResponse() as {
        message: string[];
      };
      expect(Array.isArray(res.message)).toBe(true);
      expect(res.message.some((m) => m.includes('name'))).toBe(true);
      expect(res.message.some((m) => m.includes('count'))).toBe(true);
    }
  });
});
