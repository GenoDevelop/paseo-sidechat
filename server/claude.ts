import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { claudePath } from "./cli";
import { createInterface } from "node:readline";
import type { State } from "../shared/rpc";
import type { Worker } from "./process";

type Snapshot = { thread: string; cwd: string; model: string };
type Exchange = { question: string; response: string };
type Pending = { id: string; question: string; cancelled: boolean; timer: ReturnType<typeof setTimeout> };

// Claude's native side_question is a control request, never a regular user turn.
// Only the CLI reads the saved parent. The plugin never serializes a transcript
// into the prompt, writes to the original session, or uses a shell to launch it.
export function launchClaude({ thread, cwd, model }: Snapshot, env: NodeJS.ProcessEnv = process.env) {
  const exe = claudePath(env);
  return spawn(
    exe,
    [
      "--print",
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--verbose",
      "--safe-mode",
      "--no-session-persistence",
      "--fork-session",
      "--resume",
      thread,
      "--tools",
      "",
      "--strict-mcp-config",
      "--permission-mode",
      "dontAsk",
      "--model",
      model,
    ],
    {
      cwd,
      windowsHide: true,
      stdio: "pipe",
      env: {
        ...env,
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
        DISABLE_AUTOUPDATER: "1",
        CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
        DISABLE_TELEMETRY: "1",
        DISABLE_ERROR_REPORTING: "1",
      },
    },
  );
}

export function claudeWorker(
  onState: (s: State) => void,
  onFailure: () => void,
  launch: typeof launchClaude = launchClaude,
): Worker {
  let cli: ChildProcessWithoutNullStreams | undefined;
  let closed = false;
  let dead = false;
  let exited = Promise.resolve();
  let active: Pending | undefined;
  const initId = randomUUID();
  let opening:
    | { resolve: (s: State) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }
    | undefined;
  let history: Exchange[] = [];
  let state: State = { phase: "opening", messages: [], model: "", error: null, usage: null };
  const started = Date.now();
  function publish(patch: Partial<State>) {
    state = { ...state, ...patch };
    if (!closed) onState(state);
  }
  function write(packet: unknown) {
    if (!cli?.stdin.writable || closed || dead) throw new Error("Claude Code unavailable");
    cli.stdin.write(JSON.stringify(packet) + "\n");
  }
  function fail(reason = "Claude Code process unavailable") {
    if (closed || dead) return;
    dead = true;
    clearTimeout(active?.timer);
    active = undefined;
    if (opening) {
      clearTimeout(opening.timer);
      opening.reject(new Error(reason));
      opening = undefined;
    } else onFailure();
  }
  function receive(line: string) {
    if (dead || closed) return;
    const event = JSON.parse(line);
    if (event.type === "control_request") {
      write({
        type: "control_response",
        response: { subtype: "error", request_id: event.request_id, error: "Interactive requests disabled" },
      });
      return;
    }
    if (
      event.type === "system" &&
      event.subtype === "control_request_progress" &&
      active &&
      event.request_id === active.id
    ) {
      const d = state.diagnostics!;
      const retry = event.status === "api_retry";
      publish({
        diagnostics: {
          ...d,
          acceptedMs: d.acceptedMs ?? Date.now() - d.startedAt!,
          retries: d.retries + Number(retry),
          stage: retry ? "Retrying connection" : "Waiting for Claude",
        },
      });
      return;
    }
    if (event.type !== "control_response") return;
    const reply = event.response;
    if (opening && reply?.request_id === initId) {
      if (reply.subtype !== "success") return fail("Claude Code could not resume this conversation.");
      const ready = opening;
      clearTimeout(ready.timer);
      opening = undefined;
      publish({
        phase: "ready",
        diagnostics: {
          forkMs: Date.now() - started,
          acceptedMs: null,
          firstTextMs: null,
          completedMs: null,
          startedAt: null,
          retries: 0,
          stage: "Ready",
        },
      });
      ready.resolve(state);
      return;
    }
    if (!active || reply?.request_id !== active.id) return;
    const pending = active;
    active = undefined;
    clearTimeout(pending.timer);
    const data = reply.response;
    const text = data?.response;
    const answered =
      !pending.cancelled &&
      reply.subtype === "success" &&
      !data?.synthetic &&
      typeof text === "string" &&
      !!text.trim();
    const complete = answered && !data.unfinished;
    const outcome = complete ? "completed" : pending.cancelled ? "interrupted" : "failed";
    if (complete) history = [...history, { question: pending.question, response: text }].slice(-20);
    const d = state.diagnostics!;
    const elapsed = Date.now() - d.startedAt!;
    publish({
      phase: "ready",
      outcome,
      error:
        outcome === "failed"
          ? answered
            ? "Claude could not finish without tools."
            : "Claude could not answer this side question. Check Claude Code availability and sign-in."
          : null,
      messages: answered ? [...state.messages, { role: "assistant", id: pending.id, text }] : state.messages,
      diagnostics: { ...d, stage: outcome, completedMs: elapsed, firstTextMs: answered ? elapsed : null },
    });
  }
  function open(parent: Snapshot) {
    if (cli || closed) throw new Error("Claude already opened");
    state.model = parent.model;
    const child = (cli = launch(parent));
    exited = new Promise<void>((resolve) =>
      child.once("close", () => {
        resolve();
        fail("Cannot resume the saved Claude Code conversation. Send a message in the main chat first.");
      }),
    );
    child.on("error", () => fail("Cannot launch Claude Code. Check PASEO_SIDECHAT_CLAUDE_EXE."));
    child.stdin.on("error", () => fail());
    child.stdout.on("error", () => fail());
    // Native errors may include user input or provider diagnostics. Never forward them.
    child.stderr.resume();
    createInterface({ input: child.stdout }).on("line", (line) => {
      try {
        receive(line);
      } catch {
        fail("Invalid Claude Code protocol response");
      }
    });
    return new Promise<State>((resolve, reject) => {
      opening = {
        resolve,
        reject,
        timer: setTimeout(() => fail("Claude Code initialization timed out"), 30000),
      };
      try {
        write({ type: "control_request", request_id: initId, request: { subtype: "initialize" } });
      } catch {
        fail();
      }
    });
  }
  return {
    async request(method, params) {
      if (dead || closed) throw new Error("Claude Code unavailable");
      if (method === "open") return open(params as Snapshot);
      if (method === "stop") {
        if (active && !active.cancelled) {
          active.cancelled = true;
          clearTimeout(active.timer);
          active.timer = setTimeout(() => fail(), 6000);
          write({ type: "control_cancel_request", request_id: active.id });
        }
        return state;
      }
      const { prompt, opId, images } = params as { prompt: string; opId: string; images?: string[] };
      if (method !== "send" || active || state.phase !== "ready" || !prompt?.trim() || images?.length)
        throw new Error("Claude side questions require a new text question.");
      const id = randomUUID();
      write({
        type: "control_request",
        request_id: id,
        request: { subtype: "side_question", question: prompt, ...(history.length ? { history } : {}) },
      });
      active = { id, question: prompt, cancelled: false, timer: setTimeout(() => fail(), 300000) };
      publish({
        phase: "running",
        error: null,
        outcome: undefined,
        messages: [...state.messages, { role: "user", opId, text: prompt }],
        diagnostics: {
          forkMs: state.diagnostics!.forkMs,
          acceptedMs: null,
          completedMs: null,
          firstTextMs: null,
          startedAt: Date.now(),
          retries: 0,
          stage: "Waiting for Claude",
        },
      });
      return state;
    },
    async dispose() {
      if (closed) return exited;
      closed = true;
      clearTimeout(active?.timer);
      if (opening) {
        clearTimeout(opening.timer);
        opening.reject(new Error("Claude sidechat closed"));
        opening = undefined;
      }
      const child = cli;
      if (!child) return;
      if (active && !active.cancelled && child.stdin.writable)
        child.stdin.write(JSON.stringify({ type: "control_cancel_request", request_id: active.id }) + "\n");
      child.stdin.end();
      const timer = setTimeout(() => {
        if (child.exitCode === null && !child.signalCode) child.kill();
      }, 2500);
      try {
        await exited;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
