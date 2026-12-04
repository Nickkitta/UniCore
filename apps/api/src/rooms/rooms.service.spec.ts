import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { eventRoomSchema } from '@unicore/shared';
import { count, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { createUser, type TestUser } from '../../test/users.js';
import { DomainError } from '../common/domain-error.js';
import { type Db, migrationsFolder } from '../db/database.js';
import { activities, exclusions, messages, participants, saved } from '../db/schema.js';
import { roomMessageLimit, RoomsService } from './rooms.service.js';

let client: PGlite;
let db: Db;
let service: RoomsService;

// The service on its own, without Nest: an in-memory PGlite with the migrations applied.
// Every test makes an event of its own, so the rooms don't mix.
beforeAll(async () => {
  client = await PGlite.create();
  const pglite = drizzle({ client });
  await migrate(pglite, { migrationsFolder });
  db = pglite;
  service = new RoomsService(db);
});

afterAll(async () => {
  await client.close();
});

async function createEvent(hostId: string) {
  const [event] = await db
    .insert(activities)
    .values({
      hostId,
      title: 'Вечер настолок',
      description: 'Играем в настольные игры и знакомимся',
      category: 'Общение',
      location: 'Корпус Г, 2-12',
      startsAt: new Date('2030-12-05T15:30:00Z'),
      capacity: 8,
    })
    .returning({ id: activities.id });
  return event.id;
}

/** Adds participants in this order, one second apart, so the roster order is known. */
async function join(activityId: string, members: { user: TestUser; isCohost?: boolean }[]) {
  const start = Date.parse('2026-12-01T10:00:00Z');
  await db.insert(participants).values(
    members.map(({ user, isCohost }, index) => ({
      activityId,
      userId: user.id,
      isCohost: isCohost ?? false,
      createdAt: new Date(start + index * 1000),
    })),
  );
}

async function messageCount(activityId: string) {
  const [row] = await db
    .select({ value: count() })
    .from(messages)
    .where(eq(messages.activityId, activityId));
  return row.value;
}

/** The code of the DomainError the promise rejects with. */
async function errorCode(promise: Promise<unknown>) {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(DomainError);
  return (error as DomainError).code;
}

describe('RoomsService access', () => {
  it('denies an outsider, a removed user, a departed one and a missing event', async () => {
    const host = await createUser(db);
    const [outsider, removed] = [await createUser(db), await createUser(db)];
    const event = await createEvent(host.id);
    await db.insert(exclusions).values({ activityId: event, userId: removed.id });

    for (const [user, id] of [
      [outsider, event],
      [removed, event],
      [outsider, randomUUID()],
    ] as const) {
      expect(await errorCode(service.room(user.id, id))).toBe('UNICORE_ROOM_DENIED');
      expect(await errorCode(service.postMessage(user.id, id, 'Привет'))).toBe(
        'UNICORE_ROOM_DENIED',
      );
    }
    expect(await messageCount(event)).toBe(0);
  });

  it('denies a member who has left', async () => {
    const host = await createUser(db);
    const member = await createUser(db);
    const event = await createEvent(host.id);
    await join(event, [{ user: member }]);
    await service.room(member.id, event);

    await db.delete(participants).where(eq(participants.userId, member.id));
    expect(await errorCode(service.room(member.id, event))).toBe('UNICORE_ROOM_DENIED');
  });
});

describe('RoomsService.room', () => {
  it('shows the host every member, cohosts first, then in the order they joined', async () => {
    const host = await createUser(db, { name: 'Организатор' });
    const anna = await createUser(db, { name: 'Аня' });
    const boris = await createUser(db, { name: 'Борис' });
    const vera = await createUser(db, { name: 'Вера' });
    const event = await createEvent(host.id);
    await join(event, [{ user: anna }, { user: boris, isCohost: true }, { user: vera }]);

    expect(await service.room(host.id, event)).toEqual({
      isCohost: false,
      members: [
        { id: boris.id, name: 'Борис', isCohost: true },
        { id: anna.id, name: 'Аня', isCohost: false },
        { id: vera.id, name: 'Вера', isCohost: false },
      ],
      messages: [],
    });
  });

  it('shows a cohost the roster, and an ordinary member none', async () => {
    const host = await createUser(db);
    const cohost = await createUser(db, { name: 'Помощник' });
    const member = await createUser(db, { name: 'Участник' });
    const event = await createEvent(host.id);
    await join(event, [{ user: cohost, isCohost: true }, { user: member }]);

    const forCohost = await service.room(cohost.id, event);
    expect(forCohost.isCohost).toBe(true);
    expect(forCohost.members.map((m) => m.id)).toEqual([cohost.id, member.id]);

    const forMember = await service.room(member.id, event);
    expect(forMember).toEqual({ isCohost: false, members: [], messages: [] });
  });

  it('shows messages of the host and the members, oldest first, with their names', async () => {
    const host = await createUser(db, { name: 'Организатор' });
    const member = await createUser(db, { name: 'Участник' });
    const event = await createEvent(host.id);
    await join(event, [{ user: member }]);

    await service.postMessage(host.id, event, 'Добро пожаловать');
    await service.postMessage(member.id, event, 'Спасибо!');

    const room = await service.room(member.id, event);
    expect(room.messages).toEqual([
      {
        id: expect.any(String),
        name: 'Организатор',
        body: 'Добро пожаловать',
        sentAt: expect.any(String),
      },
      { id: expect.any(String), name: 'Участник', body: 'Спасибо!', sentAt: expect.any(String) },
    ]);
    const [first, second] = room.messages;
    expect(new Date(first.sentAt).toISOString()).toBe(first.sentAt);
    expect(Date.parse(first.sentAt)).toBeLessThanOrEqual(Date.parse(second.sentAt));
    expect(eventRoomSchema.parse(room)).toEqual(room);
  });

  it(`shows the latest ${roomMessageLimit} messages: a new one pushes out the oldest`, async () => {
    const host = await createUser(db);
    const event = await createEvent(host.id);
    const start = Date.parse('2026-12-01T10:00:00Z');
    await db.insert(messages).values(
      Array.from({ length: roomMessageLimit }, (_, index) => ({
        activityId: event,
        authorId: host.id,
        body: `Сообщение ${index + 1}`,
        sentAt: new Date(start + index * 1000),
      })),
    );
    let bodies = (await service.room(host.id, event)).messages.map((m) => m.body);
    expect(bodies).toHaveLength(roomMessageLimit);
    expect(bodies[0]).toBe('Сообщение 1');

    await service.postMessage(host.id, event, 'Сообщение 101');
    bodies = (await service.room(host.id, event)).messages.map((m) => m.body);
    expect(bodies).toHaveLength(roomMessageLimit);
    expect(bodies[0]).toBe('Сообщение 2');
    expect(bodies.at(-1)).toBe('Сообщение 101');
    expect(await messageCount(event)).toBe(roomMessageLimit + 1);
  });

  it('sends nothing about members but their ids, names and roles', async () => {
    const host = await createUser(db);
    const member = await createUser(db, { profile: { bio: 'Секретное описание' } });
    const event = await createEvent(host.id);
    await join(event, [{ user: member }]);
    const text = JSON.stringify(await service.room(host.id, event));
    expect(text).not.toContain(member.email);
    expect(text).not.toContain('Секретное описание');
  });
});

/** Participants with their roles, exclusions and bookmarks of the event, for before/after checks. */
async function stateOf(activityId: string) {
  const byUser = (a: { userId: string }, b: { userId: string }) => a.userId.localeCompare(b.userId);
  const members = await db
    .select({ userId: participants.userId, isCohost: participants.isCohost })
    .from(participants)
    .where(eq(participants.activityId, activityId));
  const excluded = await db
    .select({ userId: exclusions.userId })
    .from(exclusions)
    .where(eq(exclusions.activityId, activityId));
  const bookmarks = await db
    .select({ userId: saved.userId })
    .from(saved)
    .where(eq(saved.activityId, activityId));
  return {
    participants: members.sort(byUser),
    exclusions: excluded.sort(byUser),
    saved: bookmarks.sort(byUser),
  };
}

/** The code of the DomainError, after checking that the event's rows didn't change. */
async function rejectedWith(activityId: string, action: () => Promise<unknown>) {
  const before = await stateOf(activityId);
  const code = await errorCode(action());
  expect(await stateOf(activityId)).toEqual(before);
  return code;
}

/** An event with a host, a cohost and two ordinary members, and an outsider. */
async function moderatedEvent() {
  const host = await createUser(db);
  const cohost = await createUser(db);
  const member = await createUser(db);
  const other = await createUser(db);
  const outsider = await createUser(db);
  const event = await createEvent(host.id);
  await join(event, [{ user: cohost, isCohost: true }, { user: member }, { user: other }]);
  return { host, cohost, member, other, outsider, event };
}

describe('RoomsService.setCohost', () => {
  it('lets the host appoint a participant and take the role away, repeats included', async () => {
    const { host, member, event } = await moderatedEvent();
    const roleOf = async () =>
      (await stateOf(event)).participants.find((row) => row.userId === member.id)?.isCohost;

    await service.setCohost(host.id, event, member.id, true);
    await service.setCohost(host.id, event, member.id, true);
    expect(await roleOf()).toBe(true);
    await service.setCohost(host.id, event, member.id, false);
    await service.setCohost(host.id, event, member.id, false);
    expect(await roleOf()).toBe(false);
  });

  it('denies anyone but the host, and the host about themselves', async () => {
    const { host, cohost, member, other, outsider, event } = await moderatedEvent();
    for (const actor of [cohost, member, outsider]) {
      const code = await rejectedWith(event, () =>
        service.setCohost(actor.id, event, other.id, true),
      );
      expect(code).toBe('UNICORE_ROOM_DENIED');
    }
    expect(await rejectedWith(event, () => service.setCohost(host.id, event, host.id, true))).toBe(
      'UNICORE_ROOM_DENIED',
    );
    expect(await errorCode(service.setCohost(host.id, randomUUID(), member.id, true))).toBe(
      'UNICORE_ROOM_DENIED',
    );
  });

  it('answers UNICORE_NOT_FOUND for a target that is not a participant', async () => {
    const { host, outsider, event } = await moderatedEvent();
    for (const target of [outsider.id, randomUUID()]) {
      expect(await rejectedWith(event, () => service.setCohost(host.id, event, target, true))).toBe(
        'UNICORE_NOT_FOUND',
      );
    }
  });
});

describe('RoomsService.removeMember', () => {
  it('lets the host remove a cohost: the seat, the role and the bookmark go', async () => {
    const { host, cohost, member, other, event } = await moderatedEvent();
    await db.insert(saved).values([
      { activityId: event, userId: cohost.id },
      { activityId: event, userId: member.id },
    ]);

    await service.removeMember(host.id, event, cohost.id);
    const state = await stateOf(event);
    expect(state.participants.map((row) => row.userId).sort()).toEqual(
      [member.id, other.id].sort(),
    );
    expect(state.exclusions).toEqual([{ userId: cohost.id }]);
    // Another user's bookmark of the same event stays.
    expect(state.saved).toEqual([{ userId: member.id }]);
    expect(await errorCode(service.room(cohost.id, event))).toBe('UNICORE_ROOM_DENIED');
  });

  it('lets a cohost remove an ordinary participant', async () => {
    const { cohost, member, event } = await moderatedEvent();
    await service.removeMember(cohost.id, event, member.id);
    expect((await stateOf(event)).exclusions).toEqual([{ userId: member.id }]);
  });

  it('denies a cohost removing a cohost, themselves or the host', async () => {
    const { host, cohost, member, event } = await moderatedEvent();
    await service.setCohost(host.id, event, member.id, true);
    for (const target of [member, cohost, host]) {
      const code = await rejectedWith(event, () =>
        service.removeMember(cohost.id, event, target.id),
      );
      expect(code, target.id).toBe('UNICORE_ROOM_DENIED');
    }
  });

  it('denies the host removing themselves', async () => {
    const { host, event } = await moderatedEvent();
    expect(await rejectedWith(event, () => service.removeMember(host.id, event, host.id))).toBe(
      'UNICORE_ROOM_DENIED',
    );
  });

  it('denies an ordinary member, an outsider and a missing event', async () => {
    const { member, other, outsider, event } = await moderatedEvent();
    for (const actor of [member, outsider]) {
      const code = await rejectedWith(event, () => service.removeMember(actor.id, event, other.id));
      expect(code).toBe('UNICORE_ROOM_DENIED');
    }
    expect(await errorCode(service.removeMember(member.id, randomUUID(), other.id))).toBe(
      'UNICORE_ROOM_DENIED',
    );
  });

  it('answers UNICORE_NOT_FOUND for a target that is not a participant', async () => {
    const { host, cohost, member, outsider, event } = await moderatedEvent();
    await service.removeMember(host.id, event, member.id);
    // An outsider, and the user already removed.
    for (const target of [outsider, member]) {
      for (const actor of [host, cohost]) {
        const code = await rejectedWith(event, () =>
          service.removeMember(actor.id, event, target.id),
        );
        expect(code).toBe('UNICORE_NOT_FOUND');
      }
    }
  });
});
