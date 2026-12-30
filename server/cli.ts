import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";

// Only the daemon can configure executables. Never search relative to the agent's
// project, interpret shell syntax, or run .cmd files. Local installs also work
// when a GUI app was started before the user's PATH changed.
function runnable(path: string) {
  if (!isAbsolute(path)) return false;
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function configured(value: string, key: string) {
  if (!runnable(value))
    throw new Error("Check " + key + ". An absolute path to an executable file is required.");
  return value;
}

function find(command: "codex" | "claude", env: NodeJS.ProcessEnv, home: string) {
  const win = process.platform === "win32";
  const name = win ? command + ".exe" : command;
  const candidates = [join(home, ".local", "bin", name)];
  if (command === "codex") {
    candidates.push(join(home, ".codex", "bin", name));
    if (win && env.APPDATA && isAbsolute(env.APPDATA)) {
      const arch = process.arch === "arm64" ? "arm64" : "x64";
      const target = arch === "arm64" ? "aarch64-pc-windows-msvc" : "x86_64-pc-windows-msvc";
      const npm = join(env.APPDATA, "npm", "node_modules", "@openai");
      const pkg = "codex-win32-" + arch;
      for (const root of [
        join(npm, "codex", "node_modules", "@openai", pkg),
        join(npm, pkg),
        join(npm, "codex"),
      ]) {
        for (const dir of ["bin", "codex"]) candidates.push(join(root, "vendor", target, dir, name));
      }
    }
  }
  for (const part of (env.PATH || env.Path || "").split(delimiter)) {
    const dir = part.trim().replace(/^"(.+)"$/, "$1");
    if (isAbsolute(dir) && !/(^|[\\/])node_modules[\\/]\.bin[\\/]?$/i.test(dir))
      candidates.push(join(dir, name));
  }
  if (!win) candidates.push(join("/opt/homebrew/bin", name), join("/usr/local/bin", name));
  const file = candidates.find(runnable);
  if (!file)
    throw new Error(
      "Cannot find " +
        name +
        " on the Paseo host. Set PASEO_SIDECHAT_" +
        command.toUpperCase() +
        "_EXE and restart the daemon.",
    );
  return file;
}

export function claudePath(env: NodeJS.ProcessEnv = process.env, home = homedir()) {
  const exe = env.PASEO_SIDECHAT_CLAUDE_EXE;
  return exe ? configured(exe, "PASEO_SIDECHAT_CLAUDE_EXE") : find("claude", env, home);
}

export function codexPath(env: NodeJS.ProcessEnv = process.env, home = homedir()) {
  const exe = env.PASEO_SIDECHAT_CODEX_EXE;
  return exe ? configured(exe, "PASEO_SIDECHAT_CODEX_EXE") : find("codex", env, home);
}
