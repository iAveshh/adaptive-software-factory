import { isAbsolute, join } from 'node:path';

/**
 * What project commands get besides the minimal environment, so that they see what the install step installed: the
 * PATH the config step published (declared tools first) and the package folders of the runner's real home, while HOME
 * stays fresh. Empty without FACTORY_STACK_HOME (local runs, an older workflow). Only named package folders, and never
 * LD_LIBRARY_PATH. One of them can hold a login: CARGO_HOME has credentials.toml after `cargo login`, so a self-hosted
 * runner must not have one (docs/workflow.md, "Trusted tools"). Trusted code keeps FACTORY_TRUSTED_PATH and uses none of this.
 * `accountHome` (network limits, a command run as another account): it cannot write the runner's package folders, so
 * they are left to their defaults under its own home, and its own program folders are added to the PATH. The toolchains
 * (RUSTUP_HOME, JAVA_HOME, DOTNET_ROOT), which are only read, stay.
 */
export function stackEnv(parent: NodeJS.ProcessEnv, accountHome?: string): Record<string, string> {
  const home = parent['FACTORY_STACK_HOME'];
  if (home === undefined || !isAbsolute(home)) return {};
  const path = parent['FACTORY_STACK_PATH'];
  const own = accountHome === undefined ? [] : [join(accountHome, '.local/bin'), join(accountHome, '.cargo/bin')];
  const out: Record<string, string> = {
    ...(path ? { PATH: [path, ...own].join(':') } : {}),
    RUSTUP_HOME: join(home, '.rustup'),
    ...(accountHome !== undefined ? {} : {
      PYTHONUSERBASE: join(home, '.local'),
      GOMODCACHE: join(home, 'go/pkg/mod'),
      CARGO_HOME: join(home, '.cargo'),
      POETRY_VIRTUALENVS_PATH: join(home, '.cache/pypoetry/virtualenvs'),
      WORKON_HOME: join(home, '.local/share/virtualenvs'),
      UV_PYTHON_INSTALL_DIR: join(home, '.local/share/uv/python'),
    }),
  };
  // Set by the setup actions (or the runner image).
  for (const name of ['JAVA_HOME', 'DOTNET_ROOT', 'GOTOOLCHAIN']) {
    const v = parent[name];
    if (v !== undefined) out[name] = v;
  }
  return out;
}
