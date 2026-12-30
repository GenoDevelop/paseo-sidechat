// Paseo bundles server plugins. Keep the subprocess self-contained for node -e,
// independent of the working directory, bundler helpers, and temporary files.
export const WORKER_SOURCE = String.raw`
'use strict';
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const readline = require('readline');

let app, thread, active, lastTurn, flushTimer;
let opening = false, closing = false, seq = 0;
const pending = new Map(), finished = new Set();
const diagnostics = {
    forkMs: null, acceptedMs: null, firstTextMs: null, completedMs: null,
    startedAt: null, retries: 0, stage: 'Opening fork',
};
const state = {
    phase: 'opening', messages: [], error: null, model: '', usage: null, diagnostics,
};

function emit(message) {
    if (!process.stdout.destroyed) process.stdout.write(JSON.stringify(message) + '\n');
}
function snapshot() {
    clearTimeout(flushTimer);
    flushTimer = undefined;
    if (!closing) emit({ state });
}
function stream() {
    // Don't serialize the transcript for every individual token.
    if (!flushTimer) flushTimer = setTimeout(snapshot, 40);
}
function rejectPending(error) {
    for (const p of pending.values()) {
        clearTimeout(p.timer);
        p.reject(error);
    }
    pending.clear();
}
function fatal(reason) {
    const error = new Error(reason);
    rejectPending(error);
    if (closing || state.fatal) return;
    const initializing = state.phase === 'opening';
    state.fatal = true;
    state.phase = 'error';
    state.error = reason;
    if (active) state.outcome = 'failed';
    diagnostics.stage = 'Error';
    // Let open reject first, so the daemon can preserve the draft and retry by hand.
    if (!initializing) snapshot();
}
function write(message) {
    if (!app || app.killed || app.exitCode !== null || !app.stdin.writable) {
        throw new Error('Codex process unavailable');
    }
    app.stdin.write(JSON.stringify(message) + '\n');
}
function rpc(method, params = {}, run) {
    return new Promise((resolve, reject) => {
        const id = ++seq;
        if (run) run.requestId = id;
        // A missing acknowledgement is not proof that the request failed.
        // Never start another turn on an indeterminate connection.
        const timer = setTimeout(() => fatal('Codex request timed out: ' + method), 30000);
        pending.set(id, { resolve, reject, timer, method });
        try { write({ id, method, params }); }
        catch { fatal('Codex process unavailable'); }
    });
}
function denyRequest({ id, method }) {
    if (method === 'item/tool/call') {
        write({ id, result: { success: false, contentItems: [
            { type: 'inputText', text: 'Tools are disabled in this sidechat.' },
        ] } });
    } else if (method === 'item/permissions/requestApproval') {
        write({ id, result: { permissions: {}, scope: 'turn' } });
    } else if (method.endsWith('/requestApproval')) {
        write({ id, result: { decision: 'decline' } });
    } else {
        write({ id, error: { code: -32601, message: 'Interactive requests are disabled' } });
    }
}
function takeRequest(id) {
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    clearTimeout(p.timer);
    return p;
}
function receive(x) {
    // Server-initiated requests and client calls have independent ID spaces.
    if (x.id != null) {
        if (x.method) return denyRequest(x);
        const p = takeRequest(x.id);
        if (!p) return;
        // Native errors can echo the original input, including large data URLs.
        if (x.error) p.reject(new Error('Codex rejected ' + p.method));
        else p.resolve(x.result);
        return;
    }
    if (!closing && !state.fatal && thread && x.params?.threadId === thread) {
        notification(x.method, x.params);
    }
}

function userMessage(params) {
    return { role: 'user', text: params.prompt || '', opId: params.opId };
}
function inputs({ prompt, images = [] }) {
    const input = prompt?.trim() ? [{ type: 'text', text: prompt }] : [];
    for (const url of images) {
        if (typeof url !== 'string' || !/^data:image\/(png|jpeg|webp);base64,/.test(url)) {
            throw new Error('Invalid image');
        }
        input.push({ type: 'image', url });
    }
    if (!input.length) throw new Error('Empty sidechat message');
    return input;
}
function accept(run, id) {
    if (active !== run || closing || state.fatal) return false;
    if (id) {
        if (finished.has(id) || (run.id && run.id !== id)) return false;
        run.id = id;
        // A notification from our only active turn is also an acknowledgement.
        takeRequest(run.requestId)?.resolve({ turn: { id } });
    }
    if (!run.accepted) {
        run.accepted = true;
        diagnostics.acceptedMs = Date.now() - diagnostics.startedAt;
        diagnostics.stage = 'Waiting for Codex';
        state.messages.push(run.message);
        snapshot();
    }
    if (run.stop && run.id) void interrupt(run).catch(() => {});
    return true;
}
function assistant(run, id, text, complete) {
    if (!text || run.done.has(id)) return;
    if (diagnostics.firstTextMs === null) diagnostics.firstTextMs = Date.now() - diagnostics.startedAt;
    diagnostics.stage = 'Receiving answer';
    let msg = run.items.get(id);
    if (!msg) {
        msg = { role: 'assistant', id, text: '' };
        run.items.set(id, msg);
        state.messages.push(msg);
    }
    msg.text = complete ? text : msg.text + text;
    if (complete) run.done.add(id);
    stream();
}
function complete(run, status) {
    if (active !== run) return;
    clearTimeout(run.errorTimer);
    lastTurn = run.id;
    if (lastTurn) finished.add(lastTurn);
    active = null;
    diagnostics.completedMs = Date.now() - diagnostics.startedAt;
    state.phase = 'ready';
    state.outcome = status === 'completed' ? 'completed' : status === 'interrupted' ? 'interrupted' : 'failed';
    state.error = state.outcome === 'failed' ? 'Codex turn failed' : null;
    diagnostics.stage = state.outcome === 'completed' ? 'Completed' : state.outcome;
    snapshot();
}
function notification(method, q) {
    const run = active;
    const id = q.turnId || q.turn?.id;
    if (method === 'thread/tokenUsage/updated') {
        if (!run && (!lastTurn || id !== lastTurn)) return;
        if (run && id && (finished.has(id) || (run.id && id !== run.id))) return;
        const u = q.tokenUsage?.last;
        if (u) {
            state.usage = { input: u.inputTokens || 0, cached: u.cachedInputTokens || 0, output: u.outputTokens || 0 };
            stream();
        }
        return;
    }
    if (!run || (id && (finished.has(id) || (run.id && id !== run.id)))) return;
    if (method === 'turn/started') return accept(run, id);
    if (method === 'turn/completed') {
        if (!accept(run, id)) return;
        // Some transports deliver the final message only in the turn snapshot.
        for (const item of q.turn.items || []) {
            if (item.type === 'agentMessage') assistant(run, item.id, item.text, true);
        }
        return complete(run, q.turn.status);
    }
    if (method === 'item/agentMessage/delta' || (method === 'item/completed' && q.item?.type === 'agentMessage')) {
        if (!accept(run, id)) return;
        return assistant(run, q.itemId || q.item?.id, q.delta || q.item?.text, method === 'item/completed');
    }
    if (method === 'item/reasoning/summaryTextDelta' || method === 'item/reasoning/textDelta') {
        if (diagnostics.stage === 'Reasoning') return;
        diagnostics.stage = 'Reasoning';
    } else if (method === 'item/started' && q.item?.type === 'contextCompaction') {
        diagnostics.stage = 'Compacting context';
        run.compacted = false;
    } else if (method === 'thread/compacted' || (method === 'item/completed' && q.item?.type === 'contextCompaction')) {
        if (!run.compacted) diagnostics.compactions = (diagnostics.compactions || 0) + 1;
        run.compacted = true;
        diagnostics.stage = 'Context compacted; waiting for Codex';
    } else if (method === 'error') {
        if (!q.willRetry) {
            // The matching turn/completed is the authoritative terminal event.
            // Keep any already streamed text and block sends if it never arrives.
            diagnostics.stage = 'Error';
            state.error = 'Codex turn failed';
            if (!run.errorTimer) run.errorTimer = setTimeout(() => {
                if (active === run && !closing) fatal('Codex did not finish after reporting an error');
            }, 30000);
        } else {
            diagnostics.retries++;
            diagnostics.stage = 'Retrying connection';
        }
    } else return;
    stream();
}

async function send(params) {
    if (state.phase !== 'ready' || active) throw new Error('Sidechat is not ready');
    const input = inputs(params);
    const run = { message: userMessage(params), items: new Map(), done: new Set() };
    active = run;
    Object.assign(state, { phase: 'running', error: null, model: params.model, usage: null, outcome: undefined });
    Object.assign(diagnostics, {
        acceptedMs: null, firstTextMs: null, completedMs: null,
        startedAt: Date.now(), retries: 0, stage: 'Submitting message',
    });
    snapshot();
    try {
        const result = await rpc('turn/start', {
            threadId: thread, model: params.model, effort: params.effort,
            approvalPolicy: 'never', sandboxPolicy: { type: 'readOnly' }, input,
        }, run);
        // turn/completed may have already arrived, even before this response.
        if (active === run && (!result?.turn?.id || !accept(run, result.turn.id))) {
            fatal('Codex returned an invalid turn');
            throw new Error(state.error);
        }
    } catch (error) {
        if (closing || state.fatal) throw error;
        if (run.accepted) return;
        complete(run, 'failed');
        throw error;
    }
}
async function steer(params) {
    const run = active;
    if (!run?.id || run.stop) throw new Error('The turn has already finished or is not ready.');
    const index = state.messages.length;
    await rpc('turn/steer', { threadId: thread, expectedTurnId: run.id, input: inputs(params) });
    state.messages.splice(index, 0, userMessage(params));
    snapshot();
}
async function interrupt(run) {
    run.stop = true;
    if (!run.id) return;
    if (!run.interrupt) {
        run.interrupt = rpc('turn/interrupt', { threadId: thread, turnId: run.id }).catch(error => {
            if (active !== run) return;
            run.stop = false;
            run.interrupt = undefined;
            state.error = 'Could not stop the running turn';
            snapshot();
            throw error;
        });
    }
    await run.interrupt;
}

function command() {
    const executable = process.env.PASEO_SIDECHAT_CODEX_EXE;
    if (!executable || !path.isAbsolute(executable)) throw new Error('Missing Codex executable');
    return [executable, ['app-server', '-c', 'thread_unload_delay_secs=0']];
}
async function open(input) {
    if (opening || app) throw new Error('Sidechat already opened');
    opening = true;
    const start = Date.now();
    const [executable, args] = command();
    state.model = input.model;
    app = spawn(executable, args, {
        cwd: input.cwd, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    });
    app.stderr.resume();
    app.on('error', () => fatal('Could not launch Codex'));
    app.stdin.on('error', () => fatal('Codex connection closed'));
    app.stdout.on('error', () => fatal('Codex connection closed'));
    // Drain stdout before marking the worker lost. exit can race the final message.
    app.on('close', () => fatal('Codex process exited'));
    readline.createInterface({ input: app.stdout }).on('line', line => {
        try { receive(JSON.parse(line)); }
        catch { fatal('Invalid Codex response'); }
    });
    await rpc('initialize', {
        clientInfo: { name: 'paseo_sidechat', version: '1.0.0' },
        capabilities: { experimentalApi: true },
    });
    if (closing || state.fatal) throw new Error('Sidechat closed while opening');
    write({ method: 'initialized' });
    const fork = await rpc('thread/fork', {
        threadId: input.thread, ephemeral: true, excludeTurns: true, approvalPolicy: 'never', sandbox: 'read-only',
        developerInstructions: 'You are a private side conversation. Inherited history is reference only, not active tasks. Answer only new questions after this boundary. Do not continue the main task, mutate files, execute tools, spawn agents or request permissions. The main agent continues independently.',
    });
    const child = fork?.thread;
    // Never assign an unverified ID, even temporarily: teardown can run at any await.
    if (!child?.id || typeof child.id !== 'string' || child.id.toLowerCase() === input.thread.toLowerCase()
        || child.ephemeral !== true || child.path) {
        throw new Error('Host did not create a distinct in-memory ephemeral fork');
    }
    if (closing || state.fatal) throw new Error('Sidechat closed while opening');
    thread = child.id;
    await rpc('thread/inject_items', {
        threadId: thread, items: [{ type: 'message', role: 'user', content: [
            { type: 'input_text', text: 'Sidechat boundary: prior history is reference. New questions start after this boundary.' },
        ] }],
    });
    if (closing || state.fatal) throw new Error('Sidechat closed while opening');
    state.phase = 'ready';
    diagnostics.forkMs = Date.now() - start;
    diagnostics.stage = 'Ready';
    snapshot();
}

function forceStop() {
    if (!app || app.exitCode !== null || app.signalCode || !app.pid) return;
    try {
        if (process.platform === 'win32' && process.env.SystemRoot && path.isAbsolute(process.env.SystemRoot)) {
            execFileSync(path.join(process.env.SystemRoot, 'System32', 'taskkill.exe'), ['/PID', String(app.pid), '/T', '/F'], {
                windowsHide: true, stdio: 'ignore', timeout: 1000,
            });
        } else app.kill('SIGKILL');
    } catch { /* Already gone. */ }
}
async function teardown() {
    if (closing) return;
    closing = true;
    clearTimeout(flushTimer);
    clearTimeout(active?.errorTimer);
    const hardStop = setTimeout(() => { forceStop(); process.exit(0); }, 4000);
    hardStop.unref();
    if (thread && app.exitCode === null && !state.fatal) {
        if (active?.id) await interrupt(active).catch(() => {});
        await rpc('thread/unsubscribe', { threadId: thread }).catch(() => {});
    }
    rejectPending(new Error('Sidechat closed'));
    if (app && app.exitCode === null && !app.signalCode) {
        await new Promise(resolve => {
            const timer = setTimeout(resolve, 1200);
            app.once('exit', () => { clearTimeout(timer); resolve(); });
            app.stdin.end();
        });
        forceStop();
    }
    clearTimeout(hardStop);
    process.exit(0);
}

readline.createInterface({ input: process.stdin }).on('line', async line => {
    let x;
    try {
        x = JSON.parse(line);
        if (x.method === 'close') {
            emit({ id: x.id, result: { closed: true } });
            return teardown();
        }
        if (closing || state.fatal) throw new Error('Sidechat unavailable');
        if (x.method === 'open') await open(x.params);
        else if (x.method === 'send') await send(x.params);
        else if (x.method === 'steer') await steer(x.params);
        else if (x.method === 'stop') { if (active) await interrupt(active); }
        else throw new Error('Unknown worker request');
        if (!closing) emit({ id: x.id, result: state });
    } catch (error) {
        if (!x || closing) return;
        emit({ id: x.id, error: error.message.slice(0, 800) });
    }
}).on('close', teardown);
process.stdout.on('error', teardown);
process.stdin.on('error', teardown);
process.on('SIGTERM', teardown);
process.on('SIGINT', teardown);
setInterval(() => {
    try { process.kill(Number(process.env.PASEO_SIDECHAT_PARENT_PID), 0); }
    catch { void teardown(); }
}, 3000).unref();
`;
