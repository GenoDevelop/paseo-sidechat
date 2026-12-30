import { randomBytes } from "node:crypto";
import type { Action, Chat, Item, Result, State, Update } from "../shared/rpc";
import { Images } from "./images";
import { spawnWorker, type Worker } from "./process";

import { claudeWorker } from "./claude";

type Provider = "codex" | "claude";
type Parent = { thread: string; cwd: string; model: string; provider: Provider };
type Entry = {
  book: Book;
  view: Chat;
  worker?: Worker;
  lastUsed: number;
  photoIndex: Map<string, Item["photos"]>;
  sending?: string;
  stopping: boolean;
  resolveParent: () => Promise<Parent>;
};
type Receipt = { chatId: string; result: Result };
type Book = {
  token: string;
  agentId: string;
  provider: Provider;
  chats: Map<string, Entry>;
  images: Images;
  receipts: Map<string, Receipt>;
  deleted: Set<string>;
  listeners: Set<(e: Update) => void>;
};
const ok: Result = { code: "ok" };
const expired: Result = { code: "expired" };
const failed = (e: unknown): Result => ({
  code: "failed",
  error: e instanceof Error ? e.message.slice(0, 600) : "Sidechat failed",
});

function publish(book: Book, event: Update) {
  for (const listener of book.listeners) listener(event);
}
function change(entry: Entry, patch: Partial<Chat>) {
  const before = entry.view;
  const next = (entry.view = { ...before, ...patch, revision: before.revision + 1, updated: Date.now() });
  const { messages, ...meta } = next;
  const changes: Extract<Update, { type: "change" }>["changes"] = [];
  if (before.messages !== messages)
    messages.forEach((message, index) => {
      const old = before.messages[index];
      if (
        !old ||
        old.text !== message.text ||
        old.opId !== message.opId ||
        old.id !== message.id ||
        old.role !== message.role
      )
        changes.push({ index, message });
    });
  publish(entry.book, { type: "change", meta, changes, length: messages.length });
}
function prune(entry: Entry) {
  const ids = new Set<string>();
  for (const row of [...entry.view.messages, ...entry.view.queue])
    for (const photo of row.photos ?? []) ids.add(photo.id);
  if (entry.sending) for (const photo of entry.photoIndex.get(entry.sending) ?? []) ids.add(photo.id);
  entry.book.images.release(entry.view.chatId, ids);
}

export class Sessions {
  private books = new Map<string, Book>();
  private live = new Set<Entry>();
  private retiring = new Set<Promise<void>>();
  private closed = false;
  constructor(
    private spawn = spawnWorker,
    private spawnClaude = claudeWorker,
  ) {}

  join(agentId: string, token?: string, provider: Provider = "codex") {
    const known = token ? this.books.get(token) : undefined;
    if (known && known.agentId === agentId && known.provider === provider) return known.token;
    const secret = randomBytes(32).toString("hex");
    this.books.set(secret, {
      agentId,
      provider,
      token: secret,
      chats: new Map(),
      images: new Images(),
      receipts: new Map(),
      deleted: new Set(),
      listeners: new Set(),
    });
    return secret;
  }
  book({ agentId, token }: { agentId: string; token: string }) {
    const book = this.books.get(token);
    if (this.closed || !book || book.agentId !== agentId) throw new Error("Sidechat access expired");
    return book;
  }
  subscribe(book: Book, listener: (e: Update) => void) {
    listener({ type: "sync", ids: [...book.chats.keys()] });
    // A fresh client initially reveals the most recently active conversation.
    const recent = [...book.chats.values()].sort((a, b) => b.view.updated - a.view.updated);
    for (const entry of recent) listener({ type: "chat", chat: entry.view });
    book.listeners.add(listener);
    return () => {
      book.listeners.delete(listener);
    };
  }
  check(book: Book, chatId: string, opId: string): Result {
    const receipt = book.receipts.get(opId);
    return receipt?.chatId === chatId ? receipt.result : { code: "unknown" };
  }
  async act(
    book: Book,
    chatId: string,
    opId: string,
    action: Action,
    resolveParent: () => Promise<Parent>,
  ): Promise<Result> {
    if (this.closed || book.deleted.has(chatId)) return expired;
    const previous = book.receipts.get(opId);
    if (previous) return previous.chatId === chatId ? previous.result : { code: "stale" };
    // Claim synchronously, before parent lookup, fork, upload resolution or native work.
    const receipt: Receipt = { chatId, result: { code: "pending" } };
    book.receipts.set(opId, receipt);
    try {
      receipt.result = await this.perform(book, chatId, opId, action, resolveParent);
    } catch (e) {
      receipt.result = failed(e);
    }
    return receipt.result;
  }
  private async perform(
    book: Book,
    chatId: string,
    opId: string,
    action: Action,
    resolveParent: () => Promise<Parent>,
  ): Promise<Result> {
    let entry = book.chats.get(chatId);
    if (action.type === "delete") {
      book.deleted.add(chatId);
      book.chats.delete(chatId);
      if (entry) this.retire(entry);
      book.images.remove(chatId);
      for (const [id, r] of book.receipts) if (r.chatId === chatId) book.receipts.delete(id);
      publish(book, { type: "deleted", chatId });
      return ok;
    }
    if ("prompt" in action) {
      if (book.provider === "claude" && (action.type === "steer" || action.photos.length))
        throw new Error("Claude side questions are text-only and cannot steer a turn.");
      if (!action.prompt.trim() && !action.photos.length) throw new Error("Empty message");
      if (!entry && action.type === "send" && action.first) book.images.hold(chatId, action.photos);
    }
    if (!entry) {
      if (action.type !== "send" || !action.first) return expired;
      const view: Chat = {
        chatId,
        revision: 1,
        updated: Date.now(),
        title: action.prompt.replace(/\s+/g, " ").slice(0, 60) || action.photos[0]?.name || "",
        phase: "ready",
        messages: [],
        queue: [],
        paused: false,
        busy: false,
        error: null,
        usage: null,
        model: action.model,
        effort: action.effort,
      };
      entry = { book, view, resolveParent, lastUsed: Date.now(), photoIndex: new Map(), stopping: false };
      book.chats.set(chatId, entry);
      publish(book, { type: "chat", chat: view });
    }
    const v = entry.view;
    if (action.type === "rename") {
      change(entry, { title: action.title });
      return ok;
    }
    if (action.type === "end") {
      if (!v.expired) this.expire(entry, "ended");
      return ok;
    }
    if (v.expired) return expired;
    switch (action.type) {
      case "stop": {
        entry.stopping = true;
        change(entry, { paused: true });
        if (v.phase === "opening") {
          this.expire(entry, "ended");
          return ok;
        }
        if (entry.worker && v.phase === "running") await entry.worker.request("stop");
        return ok;
      }
      case "pause":
        change(entry, { paused: action.paused });
        if (!action.paused) this.drain(entry, true);
        return ok;
      case "move":
      case "remove":
      case "now": {
        const queue = v.queue.slice();
        const i = queue.findIndex((q) => q.opId === action.item);
        if (i < 0 || entry.sending === action.item) return { code: "stale" };
        if (action.type === "now") {
          if (book.provider === "claude" && v.phase === "running") return { code: "stale" };
          return this.dispatch(entry, queue[i], v.phase === "running");
        }
        const [item] = queue.splice(i, 1);
        if (action.type === "move") queue.splice(Math.max(0, i + action.by), 0, item);
        change(entry, { queue });
        prune(entry);
        return ok;
      }
      case "send":
      case "enqueue":
      case "steer": {
        const { prompt, photos, model, effort } = action;
        const item = { opId, prompt, photos, model, effort };
        if (action.type === "enqueue") {
          book.images.hold(chatId, action.photos);
          change(entry, { queue: [...v.queue, item] });
          this.drain(entry);
          return ok;
        }
        if (action.type === "send" && action.first && (entry.worker || v.messages.length))
          return { code: "stale" };
        return this.dispatch(entry, item, action.type === "steer");
      }
    }
  }

  private retire(entry: Entry) {
    this.live.delete(entry);
    const worker = entry.worker;
    entry.worker = undefined;
    if (worker) {
      const done = worker
        .dispose()
        .catch(() => {})
        .finally(() => {
          this.retiring.delete(done);
        });
      this.retiring.add(done);
    }
  }
  private expire(entry: Entry, reason: NonNullable<Chat["expired"]>) {
    this.retire(entry);
    change(entry, { phase: "closed", expired: reason, paused: true, busy: false });
  }
  private reserve(entry: Entry): Result {
    if (this.live.size >= 3) {
      const idle = [...this.live]
        .filter((e) => e.view.phase === "ready" && !e.sending && (!e.view.queue.length || e.view.paused))
        .sort((a, b) => a.lastUsed - b.lastUsed)[0];
      if (!idle)
        return {
          code: "capacity",
          choices: [...this.live].filter((e) => e.book === entry.book).map((e) => ({ id: e.view.chatId })),
        };
      this.expire(idle, "capacity");
    }
    this.live.add(entry);
    return ok;
  }
  private async open(entry: Entry) {
    const valid = () => !this.closed && this.live.has(entry) && !entry.view.expired;
    try {
      const [parent] = await Promise.all([entry.resolveParent(), ...this.retiring]);
      if (!valid()) return;
      if ((parent.provider ?? "codex") !== entry.book.provider)
        throw new Error("Provider changed. Reopen the panel.");
      const spawn = parent.provider === "claude" ? this.spawnClaude : this.spawn;
      const worker = (entry.worker = spawn(
        (s) => {
          if (entry.worker === worker) this.receive(entry, s);
        },
        () => {
          if (entry.worker === worker) this.expire(entry, "failure");
        },
      ));
      await worker.request("open", parent);
    } catch (error) {
      if (valid()) {
        this.retire(entry);
        change(entry, { phase: "ready", paused: true });
      }
      throw error;
    }
  }
  private async dispatch(entry: Entry, item: Item, steer: boolean): Promise<Result> {
    const { view: v, book } = entry;
    if (v.expired || this.closed) return expired;
    if (entry.sending || (steer ? v.phase !== "running" || entry.stopping : v.phase !== "ready"))
      return { code: "stale" };
    book.images.hold(v.chatId, item.photos);
    if (!entry.worker) {
      const slot = this.reserve(entry);
      if (slot.code !== "ok") {
        prune(entry);
        return slot;
      }
    }
    entry.sending = item.opId;
    entry.photoIndex.set(item.opId, item.photos);
    entry.lastUsed = Date.now();
    entry.stopping = false;
    change(entry, {
      busy: true,
      error: null,
      phase: entry.worker ? v.phase : "opening",
      ...(steer
        ? {}
        : {
            model: book.provider === "claude" ? v.model : item.model,
            effort: item.effort,
            paused: v.paused && v.queue.length > 0,
          }),
    });
    try {
      if (!entry.worker) await this.open(entry);
      if (!entry.worker || entry.stopping || entry.view.expired) return expired;
      const images = book.images.inputs(v.chatId, item.photos);
      await entry.worker.request(steer ? "steer" : "send", {
        prompt: item.prompt,
        model: item.model,
        effort: item.effort,
        opId: item.opId,
        images,
      });
      if (
        !entry.view.expired &&
        !book.deleted.has(v.chatId) &&
        entry.view.queue.some((q) => q.opId === item.opId)
      )
        change(entry, { queue: entry.view.queue.filter((q) => q.opId !== item.opId) });
      return ok;
    } catch (e) {
      if (entry.view.messages.some((m) => m.opId === item.opId)) return ok;
      if (!book.deleted.has(v.chatId) && !entry.view.expired)
        change(entry, { paused: true, error: failed(e).error || null });
      return failed(e);
    } finally {
      entry.sending = undefined;
      if (!book.deleted.has(v.chatId) && !entry.view.expired) {
        change(entry, { busy: false });
        prune(entry);
        this.drain(entry);
      }
    }
  }
  private receive(entry: Entry, state: State) {
    const v = entry.view;
    const messages = state.messages.map((m) => (m.opId ? { ...m, photos: entry.photoIndex.get(m.opId) } : m));
    const done = v.phase === "running" && state.phase === "ready";
    if (done) entry.lastUsed = Date.now();
    const paused =
      v.paused || entry.stopping || (done && state.outcome !== "completed") || state.phase === "error";
    // The native turn can be accepted before the RPC reply. Never leave an
    // accepted item among drafts even if the worker dies after this snapshot.
    const accepted = entry.sending && messages.some((m) => m.opId === entry.sending);
    const queue = accepted ? v.queue.filter((q) => q.opId !== entry.sending) : v.queue;
    change(entry, { ...state, outcome: state.outcome, messages, paused, queue });
    if (state.fatal || state.phase === "closed" || state.phase === "error") this.expire(entry, "failure");
    else if (done) this.drain(entry);
  }
  private drain(entry: Entry, manual = false) {
    const v = entry.view;
    if (v.expired || entry.sending || v.paused || v.phase !== "ready" || !v.queue.length) return;
    if (!manual && v.outcome !== "completed") return;
    void this.dispatch(entry, v.queue[0], false).then((r) => {
      if (r.code !== "ok" && !v.expired && !entry.book.deleted.has(v.chatId)) change(entry, { paused: true });
    });
  }
  maintenance(now = Date.now()) {
    for (const e of this.live)
      if (e.view.phase === "ready" && !e.sending && now - e.lastUsed >= 1200000) this.expire(e, "idle");
    for (const book of this.books.values()) book.images.sweep(now);
  }
  async shutdown() {
    this.closed = true;
    for (const entry of this.live) this.retire(entry);
    for (const book of this.books.values()) book.listeners.clear();
    this.books.clear();
    await Promise.all(this.retiring);
  }
}
