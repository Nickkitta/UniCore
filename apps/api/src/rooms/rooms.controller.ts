import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import {
  type EventRoomResponse,
  idSchema,
  type PostMessageRequest,
  postMessageRequestSchema,
} from '@unicore/shared';
import { type AuthUser, CurrentUser } from '../common/current-user.decorator.js';
import { RoomsService } from './rooms.service.js';

/** The room of an event: /v1/activities/:id/room and /v1/activities/:id/messages. */
@Controller('activities/:id')
export class RoomsController {
  constructor(private readonly rooms: RoomsService) {}

  @Get('room')
  room(
    @CurrentUser() user: AuthUser,
    @Param('id', { schema: idSchema }) id: string,
  ): Promise<EventRoomResponse> {
    return this.rooms.room(user.userId, id);
  }

  /** 204: the client reloads the room. */
  @Post('messages')
  @HttpCode(HttpStatus.NO_CONTENT)
  postMessage(
    @CurrentUser() user: AuthUser,
    @Param('id', { schema: idSchema }) id: string,
    @Body({ schema: postMessageRequestSchema }) body: PostMessageRequest,
  ): Promise<void> {
    return this.rooms.postMessage(user.userId, id, body.body);
  }
}
