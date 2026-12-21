// The PATH of everything the RUNNER starts (sudo, pkill, pgrep, find, chown, chmod, git, getent, sleep). Test support, never bundled.
// The runner holds the model credential, so a command it resolves through a folder the agent's account can write (on a hosted
// runner /opt, with the tool cache and /opt/pipx_bin, is world-writable) is a command the agent chose. The trusted side
// therefore never uses the PATH it inherits: it uses these system folders only, and the probe proves, as the agent's account,
// that none of them (nor any folder above them) can be written. node is always started by an absolute path (process.execPath).
// The agent's own PATH is a separate thing (agentPath in run-case.ts).
export const TRUSTED_PATH = '/usr/sbin:/usr/bin:/sbin:/bin';
export const TRUSTED_PATH_ENTRIES: readonly string[] = TRUSTED_PATH.split(':');
