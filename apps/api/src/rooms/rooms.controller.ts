import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
} from '@nestjs/common';
import {
  type EventRoomResponse,
  idSchema,
  type PostMessageRequest,
  postMessageRequestSchema,
  type SetCohostRequest,
  setCohostRequestSchema,
} from '@unicore/shared';
import { type AuthUser, CurrentUser } from '../common/current-user.decorator.js';
import { RoomsService } from './rooms.service.js';

/**
 * The room of an event under /v1/activities/:id: the room, messages, cohosts and removals.
 * Changes answer 204: the client reloads the room.
 */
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

  @Post('messages')
  @HttpCode(HttpStatus.NO_CONTENT)
  postMessage(
    @CurrentUser() user: AuthUser,
    @Param('id', { schema: idSchema }) id: string,
    @Body({ schema: postMessageRequestSchema }) body: PostMessageRequest,
  ): Promise<void> {
    return this.rooms.postMessage(user.userId, id, body.body);
  }

  @Put('members/:userId/cohost')
  @HttpCode(HttpStatus.NO_CONTENT)
  setCohost(
    @CurrentUser() user: AuthUser,
    @Param('id', { schema: idSchema }) id: string,
    @Param('userId', { schema: idSchema }) userId: string,
    @Body({ schema: setCohostRequestSchema }) body: SetCohostRequest,
  ): Promise<void> {
    return this.rooms.setCohost(user.userId, id, userId, body.enabled);
  }

  @Delete('members/:userId')
  @HttpCode(HttpStatus.NO_CONTENT)
  removeMember(
    @CurrentUser() user: AuthUser,
    @Param('id', { schema: idSchema }) id: string,
    @Param('userId', { schema: idSchema }) userId: string,
  ): Promise<void> {
    return this.rooms.removeMember(user.userId, id, userId);
  }
}
