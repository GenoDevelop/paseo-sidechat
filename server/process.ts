import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { codexPath } from "./cli";
import { WORKER_SOURCE } from "./worker-source";
import type { State } from "../shared/rpc";

export type Worker = {
  request(method: string, params?: unknown): Promise<State>;
  dispose(): Promise<void>;
};

export function spawnWorker(onState: (s: State) => void, onFailure: () => void): Worker {
  const child = spawn(process.execPath, ["-e", WORKER_SOURCE], {
    env: {
      ...process.env,
      PASEO_SIDECHAT_CODEX_EXE: codexPath(),
      ELECTRON_RUN_AS_NODE: "1",
      PASEO_SIDECHAT_PARENT_PID: String(process.pid),
    },
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const pending = new Map<
    number,
    { resolve: (value: State) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }
  >();
  let seq = 0,
    closing = false,
    failed = false;
  const rejectAll = () => {
    for (const p of pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error("Sidechat process unavailable"));
    }
    pending.clear();
  };
  const fail = () => {
    if (closing || failed) return;
    failed = true;
    rejectAll();
    onFailure();
  };
  child.stderr.resume();
  child.stdin.on("error", fail);
  child.stdout.on("error", fail);
  child.on("error", fail);
  const exited = new Promise<void>((resolve) =>
    child.once("close", () => {
      resolve();
      fail();
    }),
  );
  createInterface({ input: child.stdout }).on("line", (line) => {
    if (closing || failed) return;
    try {
      const data = JSON.parse(line);
      if (data.state) onState(data.state);
      const p = pending.get(data.id);
      if (p) {
        clearTimeout(p.timer);
        pending.delete(data.id);
        if (data.error) p.reject(new Error(data.error));
        else p.resolve(data.result);
      }
    } catch {
      fail();
    }
  });
  return {
    request(method, params = {}) {
      return new Promise<State>((resolve, reject) => {
        if (closing || failed) return reject(new Error("Sidechat process unavailable"));
        const id = ++seq;
        const timer = setTimeout(fail, method === "open" ? 100000 : 40000);
        pending.set(id, { resolve, reject, timer });
        child.stdin.write(JSON.stringify({ id, method, params }) + "\n");
      });
    },
    async dispose() {
      if (closing) return;
      closing = true;
      rejectAll();
      child.stdin.end();
      const timer = setTimeout(() => {
        if (child.exitCode === null && !child.signalCode) child.kill();
      }, 6000);
      try {
        await exited;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
