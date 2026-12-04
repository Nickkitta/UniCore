import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import type { EventRoomResponse } from '@unicore/shared';
import { and, asc, desc, eq } from 'drizzle-orm';
import { DomainError } from '../common/domain-error.js';
import type { Db, Tx } from '../db/database.js';
import { activities, messages, participants, profiles } from '../db/schema.js';

/** How many of the latest messages a room shows. */
export const roomMessageLimit = 100;

/** Who the user is in the room of an event. */
export interface RoomRole {
  isHost: boolean;
  isCohost: boolean;
}

/**
 * The room of an event: the host and the participants talk there, and the host and the
 * cohosts see who joined. Cohosts and removals (4.8) come next. The only module that writes
 * `messages`.
 */
@Injectable()
export class RoomsService {
  constructor(@InjectDrizzle() private readonly db: Db) {}

  /**
   * The room as the user may see it: the latest messages for everyone in it, the roster for
   * the host and the cohosts only. Throws UNICORE_ROOM_DENIED to anyone else, and for an
   * event that doesn't exist.
   */
  async room(userId: string, activityId: string): Promise<EventRoomResponse> {
    // One read-only view: the access check, the roster and the messages agree.
    return this.db.transaction(
      async (tx) => {
        const role = await roomAccess(tx, activityId, userId);
        const members = role.isHost || role.isCohost ? await roster(tx, activityId) : [];
        return {
          isCohost: role.isCohost,
          members,
          messages: await latestMessages(tx, activityId),
        };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  /** Posts a message from the user; the schema has trimmed it. Throws UNICORE_ROOM_DENIED. */
  async postMessage(userId: string, activityId: string, body: string) {
    await this.db.transaction(async (tx) => {
      // A share lock: messages don't wait for each other, but a removal from the event (4.8)
      // locks it FOR UPDATE, so a removed member can't post once the removal is done.
      await roomAccess(tx, activityId, userId, 'share');
      await tx.insert(messages).values({ activityId, authorId: userId, body });
    });
  }
}

/**
 * The user's role in the room: the host or a participant, and whether a cohost. Anyone else
 * gets UNICORE_ROOM_DENIED, and so does an event that doesn't exist: the answer doesn't tell
 * whether it does. A removed or departed user has no participant row, so is denied too.
 */
export async function roomAccess(
  tx: Tx,
  activityId: string,
  userId: string,
  lock?: 'share' | 'update',
): Promise<RoomRole> {
  const query = tx
    .select({ hostId: activities.hostId })
    .from(activities)
    .where(eq(activities.id, activityId));
  const [activity] = lock ? await query.for(lock) : await query;
  if (!activity) throw new DomainError('UNICORE_ROOM_DENIED');
  if (activity.hostId === userId) return { isHost: true, isCohost: false };

  const [member] = await tx
    .select({ isCohost: participants.isCohost })
    .from(participants)
    .where(and(eq(participants.activityId, activityId), eq(participants.userId, userId)));
  if (!member) throw new DomainError('UNICORE_ROOM_DENIED');
  return { isHost: false, isCohost: member.isCohost };
}

/** The participants, cohosts first, then in the order they joined; names only. */
function roster(tx: Tx, activityId: string) {
  return tx
    .select({ id: profiles.id, name: profiles.name, isCohost: participants.isCohost })
    .from(participants)
    .innerJoin(profiles, eq(profiles.id, participants.userId))
    .where(eq(participants.activityId, activityId))
    .orderBy(desc(participants.isCohost), asc(participants.createdAt), asc(participants.userId));
}

/** The latest messages with their authors' names, oldest first. */
async function latestMessages(tx: Tx, activityId: string) {
  const rows = await tx
    .select({
      id: messages.id,
      name: profiles.name,
      body: messages.body,
      sentAt: messages.sentAt,
    })
    .from(messages)
    .innerJoin(profiles, eq(profiles.id, messages.authorId))
    .where(eq(messages.activityId, activityId))
    .orderBy(desc(messages.sentAt), desc(messages.id))
    .limit(roomMessageLimit);
  return rows.reverse().map((row) => ({ ...row, sentAt: row.sentAt.toISOString() }));
}
