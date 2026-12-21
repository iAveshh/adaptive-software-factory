import { isAbsolute, join } from 'node:path';

/**
 * What project commands get besides the minimal environment, so that they see what the install step installed: the
 * PATH the config step published (declared tools first) and the package folders of the runner's real home, while HOME
 * stays fresh. Empty without FACTORY_STACK_HOME (local runs, an older workflow). Only named package folders: no file
 * with credentials, and never LD_LIBRARY_PATH. Trusted code keeps FACTORY_TRUSTED_PATH and uses none of this.
 */
export function stackEnv(parent: NodeJS.ProcessEnv): Record<string, string> {
  const home = parent['FACTORY_STACK_HOME'];
  if (home === undefined || !isAbsolute(home)) return {};
  const path = parent['FACTORY_STACK_PATH'];
  const out: Record<string, string> = {
    ...(path ? { PATH: path } : {}),
    PYTHONUSERBASE: join(home, '.local'),
    GOMODCACHE: join(home, 'go/pkg/mod'),
    CARGO_HOME: join(home, '.cargo'),
    RUSTUP_HOME: join(home, '.rustup'),
    POETRY_VIRTUALENVS_PATH: join(home, '.cache/pypoetry/virtualenvs'),
    WORKON_HOME: join(home, '.local/share/virtualenvs'),
    UV_PYTHON_INSTALL_DIR: join(home, '.local/share/uv/python'),
    BUNDLE_PATH: join(home, '.factory-bundle'),
  };
  // Set by the setup actions (or the runner image).
  for (const name of ['JAVA_HOME', 'DOTNET_ROOT', 'GOTOOLCHAIN']) {
    const v = parent[name];
    if (v !== undefined) out[name] = v;
  }
  return out;
}
