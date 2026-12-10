import { existsSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { commands, type CliIo } from './commands/index.js';

const processIo: CliIo = {
  out: (line) => void process.stdout.write(`${line}\n`),
  err: (line) => void process.stderr.write(`${line}\n`),
  env: process.env,
  cwd: process.cwd(),
};

function printCommands(print: (line: string) => void): void {
  print('commands:');
  for (const [name, command] of Object.entries(commands)) {
    print(`  ${name}  ${command.summary}`);
  }
}

export async function main(argv: string[], io: CliIo = processIo): Promise<number> {
  const [name, ...args] = argv;
  if (name === undefined || name === 'help') {
    printCommands((line) => io.out(line));
    return 0;
  }

  const command = Object.hasOwn(commands, name) ? commands[name] : undefined;
  if (command === undefined) {
    io.err(`unknown command: ${name}`);
    printCommands((line) => io.err(line));
    return 2;
  }

  try {
    return await command.run(args, io);
  } catch (error) {
    if (error instanceof Error) {
      io.err(io.env.DEBUG === '1' ? (error.stack ?? error.message) : error.message);
    } else {
      io.err(String(error));
    }
    return 1;
  }
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(realpathSync(entry)).href) {
  const envFile = resolve(process.cwd(), '.env');
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  process.exit(await main(process.argv.slice(2)));
}
