import { memberMain } from './main.js';

process.exitCode = await memberMain(process.argv.slice(2));
