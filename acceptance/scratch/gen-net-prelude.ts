// Renders the shipped network shell (NET_FUNCTIONS) to a file: `tsx acceptance/scratch/gen-net-prelude.ts <out>`.
import { writeFileSync } from 'node:fs';
import { NET_FUNCTIONS } from '../../src/ci/net-shell.js';
writeFileSync(process.argv[2]!, NET_FUNCTIONS);
