#!/usr/bin/env node
import { createProgram } from './cli.js';

try {
  await createProgram().parseAsync();
} catch (error) {
  console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
