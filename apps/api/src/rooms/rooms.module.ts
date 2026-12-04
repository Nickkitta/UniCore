import { Module } from '@nestjs/common';
import { RoomsController } from './rooms.controller.js';
import { RoomsService } from './rooms.service.js';

/**
 * Event rooms: messages, the roster, cohosts and removals. Writes `messages` and `exclusions`,
 * and, for cohosts and removals, `participants` and `saved`.
 */
@Module({
  controllers: [RoomsController],
  providers: [RoomsService],
})
export class RoomsModule {}
