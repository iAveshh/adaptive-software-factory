// dist/factory-assistant.mjs: the assistant's tool server over stdio. Claude Code starts it at the top of the member's
// checkout: `--repo <owner>/<name> --program <factory-member.mjs>`.
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { spawnRunner } from '../cli/runner.js';
import { shownProblem } from '../cli/settings.js';
import { validRepo } from '../member/project.js';
import { resolveToken } from '../status-app/env.js';
import { createReadClient } from '../status-app/github.js';
import { createStore } from '../status-app/store.js';
import { programRunner } from './commands.js';
import { createAssistantServer } from './server.js';

export async function main(argv: string[] = process.argv.slice(2)): Promise<void> {
  try {
    const { values } = parseArgs({ args: argv, options: { repo: { type: 'string' }, program: { type: 'string' } } });
    const { repo, program } = values;
    if (repo === undefined || !validRepo(repo) || program === undefined) throw new Error('usage: factory-assistant --repo <owner>/<name> --program <factory-member.mjs>');
    // The token is for api.github.com: gh must not give the one of another host.
    process.env['GH_HOST'] = 'github.com';
    // spawnRunner starts no gh that lies in the project folder.
    const token = await resolveToken(process.env, spawnRunner);
    const store = createStore({ client: createReadClient({ token }), repo });
    const server = createAssistantServer({ repo, store, run: programRunner(resolve(program)) });
    server.server.onclose = () => store.stop();
    await server.connect(new StdioServerTransport());
  } catch (e) {
    process.stderr.write(`factory assistant: ${shownProblem((e instanceof Error ? e.message : String(e)).replace(/\s+/g, ' ').trim())}\n`);
    process.exit(1);
  }
}

await main();
