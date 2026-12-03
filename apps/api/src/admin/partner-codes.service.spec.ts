import { PGlite } from '@electric-sql/pglite';
import { errorStatus } from '@unicore/shared';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { createPartnerCode } from '../../test/partner-codes.js';
import { createUser } from '../../test/users.js';
import { DomainError } from '../common/domain-error.js';
import { type Db, migrationsFolder } from '../db/database.js';
import { partnerCodes } from '../db/schema.js';
import { hashPartnerCode, PartnerCodesService } from './partner-codes.service.js';

let client: PGlite;
let db: Db;
const service = new PartnerCodesService();

// The service on its own, without Nest: an in-memory PGlite with the migrations applied.
beforeAll(async () => {
  client = await PGlite.create();
  const pglite = drizzle({ client });
  await migrate(pglite, { migrationsFolder });
  db = pglite;
});

afterAll(async () => {
  await client.close();
});

/** Redeems in a transaction of its own, like sign-up does; resolves to the error code or 'ok'. */
async function redeem(code: string, userId: string, now?: Date) {
  try {
    await db.transaction((tx) => service.redeem(tx, code, userId, now));
    return 'ok';
  } catch (error) {
    expect(error).toBeInstanceOf(DomainError);
    return (error as DomainError).code;
  }
}

const codeRow = async (code: string) => {
  const [row] = await db
    .select()
    .from(partnerCodes)
    .where(eq(partnerCodes.codeHash, hashPartnerCode(code)));
  return row;
};

describe('hashPartnerCode', () => {
  it('is sha256 of the trimmed lowercase code', () => {
    expect(hashPartnerCode(' ABCdef ').toString('hex')).toBe(
      // sha256('abcdef')
      'bef57ec7f53a6d40beb640a780a639c83bc29ac8a9816f1fc6c5c6dcd93c4721',
    );
    expect(hashPartnerCode('abc')).toHaveLength(32);
  });
});

describe('PartnerCodesService.redeem', () => {
  it('marks a valid code used by the new partner', async () => {
    const user = await createUser(db, { kind: 'partner' });
    const code = await createPartnerCode(db);
    const now = new Date();

    expect(await redeem(code, user.id, now)).toBe('ok');
    expect(await codeRow(code)).toMatchObject({ usedAt: now, usedBy: user.id });
  });

  it('works once: a spent code is UNICORE_INVALID_CODE, 422', async () => {
    const first = await createUser(db, { kind: 'partner' });
    const second = await createUser(db, { kind: 'partner' });
    const code = await createPartnerCode(db);

    expect(await redeem(code, first.id)).toBe('ok');
    expect(await redeem(code, second.id)).toBe('UNICORE_INVALID_CODE');
    expect(errorStatus.UNICORE_INVALID_CODE).toBe(422);
    expect((await codeRow(code)).usedBy).toBe(first.id);
  });

  it('turns away a code spent before', async () => {
    const user = await createUser(db, { kind: 'partner' });
    const code = await createPartnerCode(db, { usedAt: new Date() });
    expect(await redeem(code, user.id)).toBe('UNICORE_INVALID_CODE');
    expect((await codeRow(code)).usedBy).toBeNull();
  });

  it('turns away an expired code, the moment of expiry included', async () => {
    const user = await createUser(db, { kind: 'partner' });
    const expiresAt = new Date(Date.now() + 60_000);
    const code = await createPartnerCode(db, { expiresAt });

    expect(await redeem(code, user.id, expiresAt)).toBe('UNICORE_INVALID_CODE');
    expect(await redeem(code, user.id, new Date(expiresAt.getTime() + 1))).toBe(
      'UNICORE_INVALID_CODE',
    );
    expect((await codeRow(code)).usedAt).toBeNull();
    expect(await redeem(code, user.id, new Date(expiresAt.getTime() - 1))).toBe('ok');
  });

  it('turns away a made-up code', async () => {
    const user = await createUser(db, { kind: 'partner' });
    expect(await redeem('0123456789abcdef0123456789abcdef', user.id)).toBe('UNICORE_INVALID_CODE');
  });

  it('accepts the code in capitals and with spaces around it', async () => {
    const user = await createUser(db, { kind: 'partner' });
    const code = await createPartnerCode(db);
    expect(await redeem(`  ${code.toUpperCase()} `, user.id)).toBe('ok');
  });
});
