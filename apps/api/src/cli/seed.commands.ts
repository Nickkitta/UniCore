import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { DomainError } from '../common/domain-error.js';
import {
  buildSeedPlan,
  defaultSeedSet,
  isSeedDate,
  type SeedPlan,
  seedTimeZone,
  seedToday,
} from '../seed/seed-plan.js';
import { SeedService } from '../seed/seed.service.js';
import { type CliIo, type Command, type OfflineCommand, UsageError } from './cli.js';

interface SeedInput {
  /** The set, absolute. */
  file: string;
  /** YYYY-MM-DD: the day the set's `daysFromStart` count from. */
  startDate: string;
}

const options = '[--file <набор.json>] [--start-date ГГГГ-ММ-ДД]';

/** `--file` (from the working directory; the starter set by default) and `--start-date` (today in Volgograd). */
function parseSeedArgs(args: string[]): SeedInput {
  const input: SeedInput = { file: defaultSeedSet, startDate: seedToday() };
  for (let i = 0; i < args.length; i += 2) {
    const name = args[i];
    if (name !== '--file' && name !== '--start-date') {
      throw new UsageError(`Неизвестный параметр ${name}`);
    }
    const value = args[i + 1];
    if (value === undefined || value.startsWith('--')) throw new UsageError(`Нет значения ${name}`);
    if (name === '--file') {
      input.file = path.resolve(value);
    } else {
      if (!isSeedDate(value)) throw new UsageError('Дата должна быть в формате ГГГГ-ММ-ДД');
      input.startDate = value;
    }
  }
  return input;
}

/** Reads and checks the set; a broken one throws UNICORE_INVALID_INPUT with the reason. */
async function loadPlan({ file, startDate }: SeedInput, io: CliIo): Promise<SeedPlan> {
  let fixture: unknown;
  try {
    fixture = JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new DomainError('UNICORE_INVALID_INPUT', `Не удалось прочитать набор ${file}: ${reason}`);
  }
  const plan = buildSeedPlan(fixture, startDate);
  io.out(
    `Набор ${plan.namespace} — пользователей: ${plan.users.length}, сообществ: ${plan.organizations.length}, событий: ${plan.activities.length}`,
  );
  return plan;
}

function seedCommand(script: string, refreshDates: boolean): Command<SeedInput> {
  return {
    usage: `npm -w apps/api run ${script} -- ${options}`,
    parse: parseSeedArgs,
    async run(app, input, io) {
      const plan = await loadPlan(input, io);
      const report = await app.get(SeedService).seed(plan, { refreshDates });
      const { added } = report;
      io.out(
        `Добавлено пользователей: ${added.users}, сообществ: ${added.organizations}, событий: ${added.activities}`,
      );
      if (refreshDates) io.out(`Обновлены даты событий набора: ${report.refreshed}`);
      // The passwords stay in the file: the console may be logged or shared.
      io.out(`Пароли аккаунтов набора: ${report.accountsFile}`);
      if (report.unknownPasswords > 0) {
        io.out(
          `У существующих аккаунтов набора нет пароля в файле: ${report.unknownPasswords} — их пароли сидер не знает и не меняет`,
        );
      }
      io.out(
        refreshDates
          ? 'Кроме дат событий набора, существующие записи не изменялись'
          : 'Существующие записи и чужие события не изменялись',
      );
    },
  };
}

/** seed — adds the records of the set that are missing; changes nothing that exists. */
export const seed = seedCommand('seed', false);

/** seed:refresh — the same, and moves the dates of the set's events to those of the start date. */
export const seedRefresh = seedCommand('seed:refresh', true);

const localTime = new Intl.DateTimeFormat('sv-SE', {
  timeZone: seedTimeZone,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

/** seed:preview — checks the set and lists its events, without the database. */
export const seedPreview: OfflineCommand<SeedInput> = {
  offline: true,
  usage: `npm -w apps/api run seed:preview -- ${options}`,
  parse: parseSeedArgs,
  async run(input, io) {
    const plan = await loadPlan(input, io);
    for (const activity of plan.activities) {
      const price = activity.priceRub === 0 ? 'бесплатно' : `${activity.priceRub} ₽`;
      io.out(
        `${localTime.format(activity.startsAt)} · ${price} · мест: ${activity.capacity} · ${activity.title}`,
      );
    }
    io.out('Предпросмотр: база не открывалась, ничего не записано');
  },
};
