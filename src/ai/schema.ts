import { z } from 'zod';
import type { AiClientMessage, AiSemanticRequest, SessionAgentSnapshot } from './types';

export const AI_SCHEMA_LIMITS = {
  maxRequestIdChars: 128,
  maxMessageContentChars: 32_000,
  maxHistoryItems: 32,
  maxOptimizerInputChars: 24_000,
  maxSideChatQuestionChars: 4_000,
  maxSideChatSelectionChars: 16_384,
  maxSideChatContextChars: 64_000,
  maxFollowupsContextChars: 64_000,
  maxSessionAgentInstructionChars: 4_000,
  maxSnapshotFolders: 500,
  maxSnapshotConversations: 1_000,
  maxIdentifierChars: 256,
  maxFolderNameChars: 256,
  maxColorChars: 64,
  maxConversationTitleChars: 512,
  maxCountValue: 1_000_000,
  maxTotalPayloadChars: 256_000,
} as const;

export const AiRequestIdSchema = z.string().min(1).max(AI_SCHEMA_LIMITS.maxRequestIdChars);

export const AiConversationRoleSchema = z.enum(['user', 'assistant']);

export const AiConversationMessageSchema = z.object({
  role: AiConversationRoleSchema,
  content: z.string().max(AI_SCHEMA_LIMITS.maxMessageContentChars),
});

export const SessionAgentFolderSummarySchema = z.object({
  id: z.string().min(1).max(AI_SCHEMA_LIMITS.maxIdentifierChars),
  name: z.string().max(AI_SCHEMA_LIMITS.maxFolderNameChars),
  parentId: z.string().max(AI_SCHEMA_LIMITS.maxIdentifierChars).nullable(),
  color: z.string().max(AI_SCHEMA_LIMITS.maxColorChars).nullable(),
});

export const SessionAgentConversationSummarySchema = z.object({
  id: z.string().min(1).max(AI_SCHEMA_LIMITS.maxIdentifierChars),
  title: z.string().max(AI_SCHEMA_LIMITS.maxConversationTitleChars),
  folderId: z.string().max(AI_SCHEMA_LIMITS.maxIdentifierChars).nullable(),
  noteCount: z.number().int().nonnegative().max(AI_SCHEMA_LIMITS.maxCountValue),
  bookmarkCount: z.number().int().nonnegative().max(AI_SCHEMA_LIMITS.maxCountValue),
});

export const SessionAgentSnapshotSchema = z.object({
  folders: z.array(SessionAgentFolderSummarySchema).max(AI_SCHEMA_LIMITS.maxSnapshotFolders),
  conversations: z
    .array(SessionAgentConversationSummarySchema)
    .max(AI_SCHEMA_LIMITS.maxSnapshotConversations),
  activeConversationId: z.string().max(AI_SCHEMA_LIMITS.maxIdentifierChars).nullable(),
  totalLoaded: z.number().int().nonnegative().max(AI_SCHEMA_LIMITS.maxCountValue),
}) satisfies z.ZodType<SessionAgentSnapshot>;

const OptimizerRequestSchema = z.object({
  kind: z.literal('optimizer'),
  input: z.string().max(AI_SCHEMA_LIMITS.maxOptimizerInputChars),
  context: z.array(AiConversationMessageSchema).max(AI_SCHEMA_LIMITS.maxHistoryItems),
});

const SideChatRequestSchema = z.object({
  kind: z.literal('sideChat'),
  question: z.string().max(AI_SCHEMA_LIMITS.maxSideChatQuestionChars),
  selection: z.string().max(AI_SCHEMA_LIMITS.maxSideChatSelectionChars),
  context: z.string().max(AI_SCHEMA_LIMITS.maxSideChatContextChars),
  history: z.array(AiConversationMessageSchema).max(AI_SCHEMA_LIMITS.maxHistoryItems),
});

const FollowupsRequestSchema = z.object({
  kind: z.literal('followups'),
  context: z.string().max(AI_SCHEMA_LIMITS.maxFollowupsContextChars),
});

const SessionAgentRequestSchema = z.object({
  kind: z.literal('sessionAgent'),
  instruction: z.string().max(AI_SCHEMA_LIMITS.maxSessionAgentInstructionChars),
  snapshot: SessionAgentSnapshotSchema,
  history: z.array(AiConversationMessageSchema).max(AI_SCHEMA_LIMITS.maxHistoryItems),
});

export function estimateSemanticRequestSize(request: AiSemanticRequest): number {
  if (request.kind === 'optimizer') {
    let total = request.input.length + 16;
    for (const message of request.context) {
      total += message.role.length + message.content.length + 16;
    }
    return total;
  }

  if (request.kind === 'sideChat') {
    let total = request.question.length + request.selection.length + request.context.length + 32;
    for (const message of request.history) {
      total += message.role.length + message.content.length + 16;
    }
    return total;
  }

  if (request.kind === 'followups') {
    return request.context.length + 16;
  }

  let total =
    request.instruction.length + (request.snapshot.activeConversationId?.length ?? 0) + 64;
  for (const folder of request.snapshot.folders) {
    total +=
      folder.id.length +
      folder.name.length +
      (folder.parentId?.length ?? 0) +
      (folder.color?.length ?? 0) +
      32;
  }
  for (const conv of request.snapshot.conversations) {
    total += conv.id.length + conv.title.length + (conv.folderId?.length ?? 0) + 48;
  }
  for (const message of request.history) {
    total += message.role.length + message.content.length + 16;
  }
  return total;
}

export const AiSemanticRequestSchema = z
  .discriminatedUnion('kind', [
    OptimizerRequestSchema,
    SideChatRequestSchema,
    FollowupsRequestSchema,
    SessionAgentRequestSchema,
  ])
  .refine(
    (request) => estimateSemanticRequestSize(request) <= AI_SCHEMA_LIMITS.maxTotalPayloadChars,
    { message: 'AI request payload exceeds maximum allowed size.' },
  ) satisfies z.ZodType<AiSemanticRequest>;

export const AiStartMessageSchema = z.object({
  type: z.literal('start'),
  requestId: AiRequestIdSchema,
  request: AiSemanticRequestSchema,
});

export const AiCancelMessageSchema = z.object({
  type: z.literal('cancel'),
  requestId: AiRequestIdSchema,
});

export const AiClientMessageSchema = z.discriminatedUnion('type', [
  AiStartMessageSchema,
  AiCancelMessageSchema,
]) satisfies z.ZodType<AiClientMessage>;

export function extractStartRequestId(message: unknown): string | null {
  if (message === null || typeof message !== 'object') return null;
  const record = message as Record<string, unknown>;
  if (record.type !== 'start') return null;
  const parsed = AiRequestIdSchema.safeParse(record.requestId);
  return parsed.success ? parsed.data : null;
}
