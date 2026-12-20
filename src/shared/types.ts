import type { CanonicalMediaExt, MediaKind } from './constants.js';

export type QuestionType = 0 | 1 | 2;
export type QuestionLevel = 0 | 1 | 2 | 3;
export type QuestionStatus = 'ready' | 'draft';

/**
 * 导出至 Responder manifest.json 的标准题目结构（绝不包含运行期 used 字段）
 */
export interface ExportedQuestion {
  uid: string;
  type: QuestionType;
  level: QuestionLevel;
  status: QuestionStatus;
  content: string;
  answer: string;
  options?: [string, string, string, string];
  option_images?: [string, string, string, string];
  info?: [string, string, string, string];
  tags: string[];
  author: string;
  updated_by: string;
  notes: string;
  image: string;
  audio: string;
  audio_start: number;
  audio_end: number;
}

/**
 * 工作台 IndexedDB 内部保存的题目结构（附带本地时间戳，导出时剔除内部字段）
 */
export interface QuestionRecord extends ExportedQuestion {
  createdAt: string;
  updatedAt: string;
  pendingMediaNote?: string;
}

export interface ManifestMediaItem {
  filename: string;
  sha256: string;
  size: number;
  ext: CanonicalMediaExt;
  mime_type: string;
}

export interface ResponderManifest {
  schema_version: 1;
  exported_at: string;
  exporter: string;
  notes?: string;
  media: ManifestMediaItem[];
  questions: ExportedQuestion[];
}

export interface StoredMediaMeta {
  filename: string;
  sha256: string;
  size: number;
  ext: CanonicalMediaExt;
  mimeType: string;
  kind: MediaKind;
  width?: number;
  height?: number;
  duration?: number;
  createdAt: string;
}

export interface StoredMediaRecord extends StoredMediaMeta {
  blob: Blob;
}

export interface ValidationIssue {
  severity: 'error' | 'warning';
  code: string;
  message: string;
  uid?: string;
  field?: string;
}

export interface DuplicateMatch {
  sourceUid: string;
  targetUid: string;
  similarity: number;
  reason: 'exact' | 'ngram';
  sourcePreview: string;
  targetPreview: string;
}

export type AiTaskType = 'format_convert' | 'review' | 'assess_difficulty' | 'suggest_distractors' | 'suggest_clues' | 'polish_stem' | 'review_and_polish';

export interface ClientAiConfig {
  endpoint: string;
  model: string;
  apiKey: string;
}

export interface AiItem {
  id: string;
  type: QuestionType;
  content: string;
  answer: string;
  options?: string[];
  info?: string[];
}

export interface AiGenerateRequest {
  task: AiTaskType;
  params: {
    source?: string;
    blockedSlots?: number[];
    items?: AiItem[];
    audience?: string;
    anchors?: Array<{content: string; level: 1 | 2 | 3}>;
  };
  clientConfig?: ClientAiConfig;
}

export interface FormatCandidate {
  type: QuestionType | null;
  content: string;
  answer: string;
  options: string[];
  info: string[];
  notes: string;
  missingFields: string[];
  sourceLines: number[];
}

export type AiGenerateResult =
  | { task: 'suggest_clues'; suggestions: Array<{slot:number;text:string;evidence:string}> }
  | { task: 'review_and_polish'; issues: Array<{id:string;severity:'error'|'warning'|'suggestion';field:string;evidence:string;message:string}>; polish:{text:string;flags:Array<{evidence:string;message:string}>}|null }
  | { task: 'polish_stem'; text:string; flags:Array<{evidence:string;message:string}> }
  | { task: 'suggest_distractors'; suggestions: Array<{slot: number; text: string}> }
  | { task: 'format_convert'; candidates: FormatCandidate[]; unmappedLines: number[] }
  | { task: 'review'; issues: Array<{id: string; severity: 'error' | 'warning' | 'suggestion'; field: string; evidence: string; message: string}> }
  | { task: 'assess_difficulty'; ratings: Array<{id: string; level: 1 | 2 | 3 | null; reason: string}> };

export interface PublicServerConfig {
  siteName: string;
  aiEnabled: boolean;
  allowClientAiConfig: boolean;
  requiresAccessCode: boolean;
  siteLockUi: boolean;
  defaultModelHint?: string;
}
