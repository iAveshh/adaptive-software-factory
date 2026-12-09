import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CoreBundle } from './types.js';

export function loadCoreBundle(coreDir: string): CoreBundle {
  const agentsPath = join(coreDir, 'AGENTS.md');
  if (!existsSync(agentsPath)) throw new Error(`core bundle is missing AGENTS.md: ${agentsPath}`);
  const skillsDir = join(coreDir, 'skills');
  const skills = existsSync(skillsDir)
    ? readdirSync(skillsDir, { withFileTypes: true })
        .filter((d) => d.isDirectory() && existsSync(join(skillsDir, d.name, 'SKILL.md')))
        .map((d) => ({ name: d.name, content: readFileSync(join(skillsDir, d.name, 'SKILL.md'), 'utf8') }))
        .sort((a, b) => a.name.localeCompare(b.name))
    : [];
  const agentsDir = join(coreDir, 'agents');
  const agents = existsSync(agentsDir)
    ? readdirSync(agentsDir, { withFileTypes: true })
        .filter((d) => d.isFile() && d.name.endsWith('.md'))
        .map((d) => ({ name: d.name.slice(0, -3), content: readFileSync(join(agentsDir, d.name), 'utf8') }))
        .sort((a, b) => a.name.localeCompare(b.name))
    : [];
  return { skills, agents, agentsMd: readFileSync(agentsPath, 'utf8') };
}
