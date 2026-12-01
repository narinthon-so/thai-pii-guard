export const ENTITY_TYPES = [
  'THAI_ID',
  'THAI_LASER_CODE',
  'PHONE',
  'BANK_ACCT',
  'EMAIL',
] as const;

export type EntityType = (typeof ENTITY_TYPES)[number];

export interface DetectedSpan {
  type: EntityType;
  value: string;
  start: number;
  end: number;
  confidence: 'high' | 'medium';
  reason: string;
}

export interface MaskResult {
  masked: string;
  spans: DetectedSpan[];
}

export interface MaskSession {
  readonly placeholderToRaw: ReadonlyMap<string, string>;
  readonly rawToPlaceholder: ReadonlyMap<string, string>;
  readonly entityCounts: Record<EntityType, number>;
  mask(text: string): MaskResult;
  restore(text: string): string;
  issuedPlaceholders(): ReadonlySet<string>;
}

export interface OutputCheckResult {
  passed: boolean;
  leakedSpans: DetectedSpan[];
  phantomTokens: string[];
  status: 'pass' | 'leaked_pii' | 'phantom_token' | 'both';
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  name?: string;
}

export interface ChatCompletionRequest {
  model?: string;
  messages: ChatMessage[];
  temperature?: number;
  max_tokens?: number;
  stream?: boolean;
  [key: string]: unknown;
}

export interface ChatCompletionChoice {
  index: number;
  message: ChatMessage;
  finish_reason: string | null;
}

export interface ChatCompletionUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
}

export interface ChatCompletionResponse {
  id: string;
  object: string;
  created: number;
  model: string;
  choices: ChatCompletionChoice[];
  usage?: ChatCompletionUsage;
  [key: string]: unknown;
}

export interface ProxyConfig {
  port: number;
  host: string;
  upstreamBaseUrl: string;
  upstreamApiKey: string;
  primaryModel: string;
  fallbackModel?: string;
  upstreamTimeoutMs: number;
  outputGuardMode: 'flag' | 'block';
  logLevel: string;
  prettyLogs: boolean;
}

export interface UpstreamCallOptions {
  baseUrl: string;
  apiKey: string;
  primaryModel: string;
  fallbackModel?: string;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
}

export interface UpstreamResult {
  response: ChatCompletionResponse;
  modelUsed: string;
  fallbackUsed: boolean;
  fallbackReason?: string;
  upstreamMs: number;
}

export interface GuardTelemetryEvent {
  reqId: string;
  modelRequested: string;
  modelUsed: string;
  fallbackUsed: boolean;
  fallbackReason?: string;
  entities: Partial<Record<EntityType, number>>;
  totalEntitiesMasked: number;
  maskMs: number;
  upstreamMs: number;
  totalMs: number;
  tokens?: {
    prompt: number;
    completion: number;
    total: number;
  };
  outputCheck: OutputCheckResult['status'];
  leakedCount: number;
  phantomTokenCount: number;
}
