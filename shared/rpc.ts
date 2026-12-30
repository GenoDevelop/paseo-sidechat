import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const CHUNK = 192 * 1024;
const id = z.string().regex(/^[\w-]{1,80}$/);
const token = z.string().regex(/^[a-f0-9]{64}$/);
const agent = z.object({ agentId: z.string().uuid() });
const access = agent.extend({ token });
const target = access.extend({ chatId: id });
export const effort = z.enum(["none", "minimal", "low", "medium", "high", "xhigh"]);
const model = z.string().trim().min(1).max(120);
const photo = z.object({
  id,
  name: z.string().max(512),
  size: z
    .number()
    .int()
    .positive()
    .max(20 * 1024 * 1024),
  mime: z.enum(["image/png", "image/jpeg", "image/webp"]),
});
const photos = z.array(photo).max(8);
const input = z.object({ prompt: z.string().trim().max(16000), photos, model, effort });
const queued = input.extend({ opId: id });
const message = z.object({
  role: z.enum(["user", "assistant"]),
  text: z.string(),
  id: z.string().optional(),
  opId: id.optional(),
  photos: photos.optional(),
});
export const state = z.object({
  phase: z.enum(["opening", "ready", "running", "closed", "error"]),
  messages: z.array(message),
  error: z.string().nullable(),
  model: z.string(),
  outcome: z.enum(["completed", "interrupted", "failed"]).optional(),
  fatal: z.boolean().optional(),
  diagnostics: z
    .object({
      forkMs: z.number().nullable(),
      acceptedMs: z.number().nullable(),
      firstTextMs: z.number().nullable(),
      completedMs: z.number().nullable(),
      startedAt: z.number().nullable(),
      retries: z.number(),
      compactions: z.number().optional(),
      stage: z.string(),
    })
    .optional(),
  usage: z.object({ input: z.number(), cached: z.number(), output: z.number() }).nullable(),
});
const meta = state.omit({ messages: true }).extend({
  chatId: id,
  title: z.string(),
  revision: z.number(),
  updated: z.number(),
  queue: z.array(queued),
  paused: z.boolean(),
  effort,
  busy: z.boolean(),
  expired: z.enum(["idle", "capacity", "failure", "ended"]).optional(),
});
const chat = meta.extend({ messages: state.shape.messages });
const action = z.discriminatedUnion("type", [
  input.extend({ type: z.literal("send"), first: z.boolean() }),
  input.extend({ type: z.literal("steer") }),
  input.extend({ type: z.literal("enqueue") }),
  z.object({ type: z.literal("stop") }),
  z.object({ type: z.literal("end") }),
  z.object({ type: z.literal("delete") }),
  z.object({ type: z.literal("rename"), title: z.string().trim().min(1).max(100) }),
  z.object({ type: z.literal("pause"), paused: z.boolean() }),
  z.object({ type: z.literal("move"), item: id, by: z.union([z.literal(-1), z.literal(1)]) }),
  z.object({ type: z.literal("remove"), item: id }),
  z.object({ type: z.literal("now"), item: id }),
]);
const result = z.object({
  code: z.enum(["ok", "capacity", "expired", "failed", "pending", "unknown", "stale"]),
  error: z.string().optional(),
  choices: z.array(z.object({ id })).optional(),
});
const event = z.discriminatedUnion("type", [
  z.object({ type: z.literal("sync"), ids: z.array(id) }),
  z.object({ type: z.literal("chat"), chat }),
  z.object({
    type: z.literal("change"),
    meta,
    changes: z.array(z.object({ index: z.number(), message })),
    length: z.number(),
  }),
  z.object({ type: z.literal("deleted"), chatId: id }),
  z.object({ type: z.literal("reset") }),
]);
const options = z.object({
  id: z.string(),
  label: z.string(),
  aliases: z.array(z.string()),
  efforts: z.array(z.object({ id: effort, label: z.string() })),
  defaultEffort: z.string().optional(),
});

export const join = defineRpc({
  name: "side.join",
  input: agent.extend({ token: token.optional() }),
  output: z.object({ token, model: z.string(), provider: z.enum(["codex", "claude"]) }),
});
export const models = defineRpc({ name: "side.models", input: agent, output: z.array(options) });
export const watch = defineSubscription({ name: "side.watch", input: access, event });
export const read = defineRpc({ name: "side.read", input: target, output: chat.nullable() });
export const act = defineRpc({
  name: "side.act",
  input: target.extend({ opId: id, action }),
  output: result,
});
export const check = defineRpc({ name: "side.check", input: target.extend({ opId: id }), output: result });
export const upload = defineRpc({
  name: "side.upload",
  input: target.extend({
    photo,
    offset: z.number().int().nonnegative(),
    data: z
      .string()
      .min(4)
      .max((CHUNK * 4) / 3),
  }),
  output: z.number(),
});
export const download = defineRpc({
  name: "side.download",
  input: target.extend({ photoId: id, offset: z.number().int().nonnegative() }),
  output: z.string(),
});

export type State = z.infer<typeof state>;
export type Chat = z.infer<typeof chat>;
export type Item = z.infer<typeof queued>;
export type Action = z.infer<typeof action>;
export type Result = z.infer<typeof result>;
export type Update = z.infer<typeof event>;
export type Model = z.infer<typeof options>;
export type Effort = z.infer<typeof effort>;
export type Access = z.infer<typeof access>;
export type Picture = z.infer<typeof photo>;
