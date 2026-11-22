import type { CommandSpec } from '../types.js';
import { versionCommand, initCommand, modulesCommand, featuresCommand } from './basic.js';
import { analyzeCommand } from './analyze.js';
import { recordCommand } from './record.js';
import { replayCommand } from './replay.js';
import { diffCommand } from './diff.js';
import { portCommand } from './port.js';
import { gateCommand } from './gate.js';
import { benchCommand } from './bench.js';
import { fuzzCommand } from './fuzz.js';
import { shadowCommand } from './shadow.js';
import { reportCommand } from './report.js';
import { watchCommand } from './watch.js';
import { doctorCommand } from './doctor.js';
import { revertCommand } from './revert.js';
import { ciCommand } from './ci.js';

export const CORE_COMMANDS: CommandSpec[] = [
  versionCommand,
  initCommand,
  analyzeCommand,
  recordCommand,
  replayCommand,
  diffCommand,
  portCommand,
  gateCommand,
  benchCommand,
  fuzzCommand,
  shadowCommand,
  reportCommand,
  watchCommand,
  doctorCommand,
  revertCommand,
  ciCommand,
  modulesCommand,
  featuresCommand,
];

export const CORE_COMMAND_MAP = new Map(CORE_COMMANDS.map((c) => [c.name, c]));
