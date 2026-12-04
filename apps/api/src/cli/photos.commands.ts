import { PhotosService } from '../photos/photos.service.js';
import { type Command, UsageError } from './cli.js';

/**
 * photos:cleanup — deletes the photos never attached to an event and uploaded more than a day
 * ago, with their files; the server does the same every hour.
 */
export const photosCleanup: Command<void> = {
  usage: 'npm -w apps/api run photos:cleanup',
  parse(args) {
    if (args.length > 0) throw new UsageError('Команда не принимает аргументов');
  },
  async run(app, _input, io) {
    const deleted = await app.get(PhotosService).cleanup();
    io.out(`Удалено неприкреплённых фото: ${deleted}`);
  },
};
