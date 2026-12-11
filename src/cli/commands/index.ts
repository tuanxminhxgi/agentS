export interface CliIo {
  out(line: string): void;
  err(line: string): void;
  env: NodeJS.ProcessEnv;
  cwd: string;
}

export interface CliCommand {
  summary: string;
  run(args: string[], io: CliIo): Promise<number>;
}

import { doctorCommand } from './doctor.js';
import { metaCommands } from './meta.js';

export const commands: Record<string, CliCommand> = {
  doctor: doctorCommand,
  ...metaCommands,
};
