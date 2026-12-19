import {
  AUDIO_EXT_SET,
  EXT_TO_MIME,
  IMAGE_EXT_SET,
  MAX_ANSWER_BYTES,
  MAX_AUTHOR_BYTES,
  MAX_CONTENT_BYTES,
  MAX_EXPORTER_BYTES,
  MAX_EXPORT_NOTES_BYTES,
  MAX_INFO_BYTES,
  MAX_NOTES_BYTES,
  MAX_OPTION_BYTES,
  MAX_TAGS,
  MAX_TAG_BYTES,
  MEDIA_FILENAME_CANONICAL_REGEX,
  MEDIA_FILENAME_IMPORT_REGEX,
  SCHEMA_VERSION,
  UUID_V4_REGEX,
  utf8ByteLength,
  type CanonicalMediaExt,
} from './constants.js';
import { extractExtFromFilename, normalizeMediaExt, normalizeMediaFilename } from './magic.js';
import type {
  ExportedQuestion,
  ManifestMediaItem,
  QuestionLevel,
  QuestionRecord,
  QuestionStatus,
  QuestionType,
  ResponderManifest,
  StoredMediaMeta,
  ValidationIssue,
} from './types.js';

export function isValidMediaRef(name: string, allowJpeg = false): boolean {
  if (!name) return true;
  if (name.includes('/') || name.includes('\\')) return false;
  return allowJpeg
    ? MEDIA_FILENAME_IMPORT_REGEX.test(name)
    : MEDIA_FILENAME_CANONICAL_REGEX.test(name);
}

export function collectQuestionMediaRefs(q: Pick<ExportedQuestion, 'image' | 'audio' | 'option_images'>): string[] {
  const refs: string[] = [];
  if (q.image) refs.push(q.image);
  if (q.audio) refs.push(q.audio);
  if (q.option_images) {
    for (const img of q.option_images) {
      if (img) refs.push(img);
    }
  }
  return refs;
}

export function toExportedQuestion(record: QuestionRecord): ExportedQuestion {
  const image = record.image ? normalizeMediaFilename(record.image) : '';
  const audio = record.audio ? normalizeMediaFilename(record.audio) : '';
  const base: ExportedQuestion = {
    uid: record.uid.toLowerCase(),
    type: record.type,
    level: record.level,
    status: record.status === 'draft' ? 'draft' : 'ready',
    content: record.content,
    answer: record.answer,
    tags: record.tags.map((t) => t.trim()).filter(Boolean),
    author: record.author.trim(),
    updated_by: record.updated_by.trim(),
    notes: record.notes,
    image,
    audio,
    audio_start: Number.isFinite(record.audio_start) && record.audio_start >= 0 ? record.audio_start : 0,
    audio_end: Number.isFinite(record.audio_end) && record.audio_end >= 0 ? record.audio_end : 0,
  };

  if (record.type === 0) {
    const opts = record.options ?? ['', '', '', ''];
    base.options = [opts[0] ?? '', opts[1] ?? '', opts[2] ?? '', opts[3] ?? ''];
    const optImgs = record.option_images;
    if (optImgs && optImgs.some((x) => Boolean(x))) {
      base.option_images = [
        optImgs[0] ? normalizeMediaFilename(optImgs[0]) : '',
        optImgs[1] ? normalizeMediaFilename(optImgs[1]) : '',
        optImgs[2] ? normalizeMediaFilename(optImgs[2]) : '',
        optImgs[3] ? normalizeMediaFilename(optImgs[3]) : '',
      ];
    }
  } else if (record.type === 2) {
    const info = record.info ?? ['', '', '', ''];
    base.info = [info[0] ?? '', info[1] ?? '', info[2] ?? '', info[3] ?? ''];
  }

  // 绝不包含运行期 used 字段或本地内部字段
  return base;
}

export function validateQuestionForExport(
  q: ExportedQuestion,
  mediaIndex?: ReadonlyMap<string, { size: number; ext: string }>,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const uid = q.uid;

  if (!UUID_V4_REGEX.test(q.uid)) {
    issues.push({
      severity: 'error',
      code: 'invalid_uid',
      uid,
      field: 'uid',
      message: `题目 UID 不是合法的 UUIDv4：${q.uid}`,
    });
  }

  if (q.type !== 0 && q.type !== 1 && q.type !== 2) {
    issues.push({
      severity: 'error',
      code: 'invalid_type',
      uid,
      field: 'type',
      message: `不支持的题型：${String(q.type)}`,
    });
  }

  if (q.level !== 0 && q.level !== 1 && q.level !== 2 && q.level !== 3) {
    issues.push({
      severity: 'error',
      code: 'invalid_level',
      uid,
      field: 'level',
      message: `难度必须在 0..3 范围内：${String(q.level)}`,
    });
  }

  if (q.status !== 'ready' && q.status !== 'draft') {
    issues.push({
      severity: 'error',
      code: 'invalid_status',
      uid,
      field: 'status',
      message: `非法题目状态：${String(q.status)}`,
    });
  }

  const contentBytes = utf8ByteLength(q.content);
  if (contentBytes > MAX_CONTENT_BYTES) {
    issues.push({
      severity: 'error',
      code: 'content_too_large',
      uid,
      field: 'content',
      message: `题干超过 16 KB 上限（当前 ${contentBytes} 字节）。`,
    });
  }

  if (!q.content.trim() && !q.image && !q.audio) {
    issues.push({
      severity: 'error',
      code: 'empty_content',
      uid,
      field: 'content',
      message: '未绑定图片或音频时，题干不能为空。',
    });
  }

  if (!q.answer.trim()) {
    issues.push({
      severity: 'error',
      code: 'empty_answer',
      uid,
      field: 'answer',
      message: '答案不能为空。',
    });
  } else if (utf8ByteLength(q.answer) > MAX_ANSWER_BYTES) {
    issues.push({
      severity: 'error',
      code: 'answer_too_large',
      uid,
      field: 'answer',
      message: '答案超过 4 KB 上限。',
    });
  }

  if (q.image) {
    if (!isValidMediaRef(q.image, false)) {
      issues.push({
        severity: 'error',
        code: 'invalid_image_ref',
        uid,
        field: 'image',
        message: `题干图片文件名不合法（必须是无 media/ 前缀的 <64-hex>.<ext>，且 .jpeg 须归一化为 .jpg）：${q.image}`,
      });
    } else {
      const ext = extractExtFromFilename(q.image);
      if (!IMAGE_EXT_SET.has(ext)) {
        issues.push({
          severity: 'error',
          code: 'wrong_image_kind',
          uid,
          field: 'image',
          message: `题干图片槽位不能引用音频文件：${q.image}`,
        });
      } else if (mediaIndex && !mediaIndex.has(q.image)) {
        issues.push({
          severity: 'error',
          code: 'missing_media',
          uid,
          field: 'image',
          message: `缺少题干图片媒体文件：${q.image}`,
        });
      }
    }
  }

  if (q.audio) {
    if (!isValidMediaRef(q.audio, false)) {
      issues.push({
        severity: 'error',
        code: 'invalid_audio_ref',
        uid,
        field: 'audio',
        message: `题干音频文件名不合法（必须是无 media/ 前缀的 <64-hex>.<ext>）：${q.audio}`,
      });
    } else {
      const ext = extractExtFromFilename(q.audio);
      if (!AUDIO_EXT_SET.has(ext)) {
        issues.push({
          severity: 'error',
          code: 'wrong_audio_kind',
          uid,
          field: 'audio',
          message: `题干音频槽位不能引用图片文件：${q.audio}`,
        });
      } else if (mediaIndex && !mediaIndex.has(q.audio)) {
        issues.push({
          severity: 'error',
          code: 'missing_media',
          uid,
          field: 'audio',
          message: `缺少题干音频媒体文件：${q.audio}`,
        });
      }
    }
  }

  if (!Number.isFinite(q.audio_start) || q.audio_start < 0) {
    issues.push({
      severity: 'error',
      code: 'invalid_audio_range',
      uid,
      field: 'audio_start',
      message: 'audio_start 必须为非负数字。',
    });
  }
  if (!Number.isFinite(q.audio_end) || q.audio_end < 0) {
    issues.push({
      severity: 'error',
      code: 'invalid_audio_range',
      uid,
      field: 'audio_end',
      message: 'audio_end 必须为非负数字。',
    });
  }
  if (q.audio_end > 0 && q.audio_end <= q.audio_start) {
    issues.push({
      severity: 'error',
      code: 'invalid_audio_range',
      uid,
      field: 'audio_end',
      message: `audio_end (${q.audio_end}) 必须大于 audio_start (${q.audio_start})。`,
    });
  }

  if (q.type === 0) {
    if (!Array.isArray(q.options) || q.options.length !== 4) {
      issues.push({
        severity: 'error',
        code: 'invalid_options',
        uid,
        field: 'options',
        message: '选择题 options 必须是长度为 4 的数组。',
      });
    } else {
      const optImgs = q.option_images;
      if (optImgs && (!Array.isArray(optImgs) || optImgs.length !== 4)) {
        issues.push({
          severity: 'error',
          code: 'invalid_option_images',
          uid,
          field: 'option_images',
          message: '选择题 option_images 若提供，长度必须为 4。',
        });
      }
      for (let i = 0; i < 4; i++) {
        const label = String.fromCharCode(65 + i);
        const text = q.options[i] ?? '';
        const img = optImgs?.[i] ?? '';
        if (utf8ByteLength(text) > MAX_OPTION_BYTES) {
          issues.push({
            severity: 'error',
            code: 'option_too_large',
            uid,
            field: `options[${i}]`,
            message: `选项 ${label} 超过 4 KB 上限。`,
          });
        }
        if (img) {
          if (!isValidMediaRef(img, false)) {
            issues.push({
              severity: 'error',
              code: 'invalid_option_image_ref',
              uid,
              field: `option_images[${i}]`,
              message: `选项 ${label} 图片文件名不合法：${img}`,
            });
          } else if (!IMAGE_EXT_SET.has(extractExtFromFilename(img))) {
            issues.push({
              severity: 'error',
              code: 'wrong_option_image_kind',
              uid,
              field: `option_images[${i}]`,
              message: `选项 ${label} 图片槽位不能引用音频文件：${img}`,
            });
          } else if (mediaIndex && !mediaIndex.has(img)) {
            issues.push({
              severity: 'error',
              code: 'missing_media',
              uid,
              field: `option_images[${i}]`,
              message: `缺少选项 ${label} 图片文件：${img}`,
            });
          }
        }
        if (!text.trim() && !img) {
          issues.push({
            severity: 'error',
            code: 'empty_option',
            uid,
            field: `options[${i}]`,
            message: `选项 ${label} 的文本与图片不能同时为空。`,
          });
        }
      }
    }

    const ansTrim = q.answer.trim().toUpperCase();
    if (ansTrim && !/^[ABCD]$/.test(ansTrim)) {
      issues.push({
        severity: 'warning',
        code: 'non_standard_choice_answer',
        uid,
        field: 'answer',
        message: `选择题答案通常应为 A/B/C/D，当前为：${q.answer}`,
      });
    }
  }

  if (q.type === 2) {
    if (!Array.isArray(q.info) || q.info.length !== 4) {
      issues.push({
        severity: 'error',
        code: 'invalid_info',
        uid,
        field: 'info',
        message: '信息题 info 必须是长度为 4 的数组。',
      });
    } else {
      for (let i = 0; i < 4; i++) {
        const clue = q.info[i] ?? '';
        if (!clue.trim()) {
          issues.push({
            severity: 'error',
            code: 'empty_info',
            uid,
            field: `info[${i}]`,
            message: `信息题第 ${i + 1} 条线索不能为空。`,
          });
        } else if (utf8ByteLength(clue) > MAX_INFO_BYTES) {
          issues.push({
            severity: 'error',
            code: 'info_too_large',
            uid,
            field: `info[${i}]`,
            message: `信息题第 ${i + 1} 条线索超过 4 KB 上限。`,
          });
        }
      }
    }
  }

  if (q.tags.length > MAX_TAGS) {
    issues.push({
      severity: 'error',
      code: 'too_many_tags',
      uid,
      field: 'tags',
      message: `标签最多 ${MAX_TAGS} 个，当前 ${q.tags.length} 个。`,
    });
  }
  for (const tag of q.tags) {
    if (utf8ByteLength(tag) > MAX_TAG_BYTES) {
      issues.push({
        severity: 'error',
        code: 'tag_too_large',
        uid,
        field: 'tags',
        message: `标签「${tag}」超过 64 字节上限。`,
      });
    }
  }

  if (utf8ByteLength(q.author) > MAX_AUTHOR_BYTES) {
    issues.push({
      severity: 'error',
      code: 'author_too_large',
      uid,
      field: 'author',
      message: 'author 超过 64 字节上限。',
    });
  }
  if (utf8ByteLength(q.updated_by) > MAX_AUTHOR_BYTES) {
    issues.push({
      severity: 'error',
      code: 'updated_by_too_large',
      uid,
      field: 'updated_by',
      message: 'updated_by 超过 64 字节上限。',
    });
  }
  if (utf8ByteLength(q.notes) > MAX_NOTES_BYTES) {
    issues.push({
      severity: 'error',
      code: 'notes_too_large',
      uid,
      field: 'notes',
      message: 'notes 内部备注超过 8192 字节上限。',
    });
  }

  if (q.status === 'draft') {
    issues.push({
      severity: 'warning',
      code: 'is_draft',
      uid,
      field: 'status',
      message: '此题仍为草稿（draft）状态，请人工核对后再切换为 ready。',
    });
  }

  return issues;
}

export function buildManifest(
  questions: readonly QuestionRecord[],
  mediaMap: ReadonlyMap<string, StoredMediaMeta>,
  exporter: string,
  notes?: string,
): { manifest: ResponderManifest; referencedFilenames: string[]; issues: ValidationIssue[] } {
  const issues: ValidationIssue[] = [];
  const trimmedExporter = exporter.trim();
  if (utf8ByteLength(trimmedExporter) > MAX_EXPORTER_BYTES) {
    issues.push({
      severity: 'error',
      code: 'exporter_too_large',
      field: 'exporter',
      message: 'exporter 超过 64 字节上限。',
    });
  }
  const trimmedNotes = notes?.trim() ?? '';
  if (trimmedNotes && utf8ByteLength(trimmedNotes) > MAX_EXPORT_NOTES_BYTES) {
    issues.push({
      severity: 'error',
      code: 'export_notes_too_large',
      field: 'notes',
      message: '导出备注超过 4096 字节上限。',
    });
  }

  const seenUids = new Set<string>();
  const exportedQuestions: ExportedQuestion[] = [];
  const refSet = new Set<string>();

  for (const record of questions) {
    const eq = toExportedQuestion(record);
    if (seenUids.has(eq.uid)) {
      issues.push({
        severity: 'error',
        code: 'duplicate_uid',
        uid: eq.uid,
        field: 'uid',
        message: `存在重复 UID：${eq.uid}`,
      });
    }
    seenUids.add(eq.uid);
    for (const ref of collectQuestionMediaRefs(eq)) {
      refSet.add(ref);
    }
    issues.push(...validateQuestionForExport(eq, mediaMap));
    exportedQuestions.push(eq);
  }

  const referencedFilenames = Array.from(refSet).sort();
  const manifestMedia: ManifestMediaItem[] = [];

  for (const filename of referencedFilenames) {
    const meta = mediaMap.get(filename);
    if (!meta) continue;
    manifestMedia.push({
      filename: meta.filename,
      sha256: meta.sha256,
      size: meta.size,
      ext: meta.ext,
      mime_type: meta.mimeType,
    });
  }

  const manifest: ResponderManifest = {
    schema_version: SCHEMA_VERSION,
    exported_at: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    exporter: trimmedExporter,
    ...(trimmedNotes ? { notes: trimmedNotes } : {}),
    media: manifestMedia,
    questions: exportedQuestions,
  };

  return { manifest, referencedFilenames, issues };
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asNonNegNumber(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return 0;
  return value;
}

function normalizeImportedMediaRef(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.includes('/') || trimmed.includes('\\')) {
    throw new Error(`媒体引用不能包含路径前缀：${trimmed}`);
  }
  if (!MEDIA_FILENAME_IMPORT_REGEX.test(trimmed)) {
    throw new Error(`媒体引用文件名不合法：${trimmed}`);
  }
  return normalizeMediaFilename(trimmed);
}

/**
 * 解析并严格校验从 .zip 导入的 manifest.json（自动归一化 .jpeg -> .jpg，丢弃运行期 used 字段）
 */
export function parseAndValidateManifestJson(
  rawText: string,
  availableMedia: ReadonlyMap<string, { sha256: string; size: number; ext: CanonicalMediaExt }>,
): { manifest: ResponderManifest; questions: QuestionRecord[]; warnings: string[] } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('manifest.json 不是有效的 JSON 文件。');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('manifest.json 根节点必须为对象。');
  }

  const obj = parsed as Record<string, unknown>;
  if (obj.schema_version !== SCHEMA_VERSION) {
    throw new Error(`不支持的 schema_version：${String(obj.schema_version)}（仅支持 1）。`);
  }

  const warnings: string[] = [];
  const rawQuestions = obj.questions;
  if (!Array.isArray(rawQuestions)) {
    throw new Error('manifest.json 缺少有效的 questions 数组。');
  }

  const now = new Date().toISOString();
  const seenUids = new Set<string>();
  const questions: QuestionRecord[] = [];
  const exportedQuestions: ExportedQuestion[] = [];
  const usedMediaSet = new Set<string>();

  for (let idx = 0; idx < rawQuestions.length; idx++) {
    const item = rawQuestions[idx];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(`questions[${idx}] 必须为对象。`);
    }
    const q = item as Record<string, unknown>;

    const rawUid = asString(q.uid).trim().toLowerCase();
    if (!UUID_V4_REGEX.test(rawUid)) {
      throw new Error(`questions[${idx}].uid 不是合法的 UUIDv4：${rawUid || '(空)'}`);
    }
    if (seenUids.has(rawUid)) {
      throw new Error(`manifest.json 存在重复 UID：${rawUid}`);
    }
    seenUids.add(rawUid);

    if (q.type !== 0 && q.type !== 1 && q.type !== 2) {
      throw new Error(`questions[${idx}].type 非法：${String(q.type)}`);
    }
    const type = q.type as QuestionType;

    const rawLevel = q.level ?? 0;
    if (rawLevel !== 0 && rawLevel !== 1 && rawLevel !== 2 && rawLevel !== 3) {
      throw new Error(`questions[${idx}].level 非法：${String(rawLevel)}`);
    }
    const level = rawLevel as QuestionLevel;

    let status: QuestionStatus = 'ready';
    if (q.status !== undefined) {
      if (q.status !== 'ready' && q.status !== 'draft') {
        throw new Error(`questions[${idx}].status 非法：${String(q.status)}`);
      }
      status = q.status;
    }

    if ('used' in q) {
      warnings.push(`questions[${idx}] 含运行期 used 字段，已在导入时自动忽略。`);
    }

    const image = normalizeImportedMediaRef(q.image);
    const audio = normalizeImportedMediaRef(q.audio);
    const audioStart = asNonNegNumber(q.audio_start);
    const audioEnd = asNonNegNumber(q.audio_end);

    if (
      (q.audio_start !== undefined && (typeof q.audio_start !== 'number' || !Number.isFinite(q.audio_start) || q.audio_start < 0)) ||
      (q.audio_end !== undefined && (typeof q.audio_end !== 'number' || !Number.isFinite(q.audio_end) || q.audio_end < 0))
    ) {
      throw new Error(`questions[${idx}] 的 audio_start / audio_end 必须为非负数字。`);
    }
    if (audioEnd > 0 && audioEnd <= audioStart) {
      throw new Error(`questions[${idx}] 的 audio_end 必须大于 audio_start。`);
    }

    const rawTags = q.tags;
    let tags: string[] = [];
    if (rawTags !== undefined) {
      if (!Array.isArray(rawTags) || rawTags.some((t) => typeof t !== 'string')) {
        throw new Error(`questions[${idx}].tags 必须为字符串数组。`);
      }
      tags = rawTags.map((t) => t.trim()).filter(Boolean);
    }

    const record: QuestionRecord = {
      uid: rawUid,
      type,
      level,
      status,
      content: asString(q.content),
      answer: asString(q.answer),
      tags,
      author: asString(q.author).trim(),
      updated_by: asString(q.updated_by).trim(),
      notes: asString(q.notes),
      image,
      audio,
      audio_start: audioStart,
      audio_end: audioEnd,
      createdAt: now,
      updatedAt: now,
    };

    if (type === 0) {
      if (!Array.isArray(q.options) || q.options.length !== 4 || q.options.some((o) => typeof o !== 'string')) {
        throw new Error(`questions[${idx}] 选择题 options 必须是长度为 4 的字符串数组。`);
      }
      record.options = [q.options[0], q.options[1], q.options[2], q.options[3]];

      if (q.option_images !== undefined) {
        if (!Array.isArray(q.option_images) || q.option_images.length !== 4) {
          throw new Error(`questions[${idx}] 选择题 option_images 长度必须为 4。`);
        }
        record.option_images = [
          normalizeImportedMediaRef(q.option_images[0]),
          normalizeImportedMediaRef(q.option_images[1]),
          normalizeImportedMediaRef(q.option_images[2]),
          normalizeImportedMediaRef(q.option_images[3]),
        ];
      }
    } else if (type === 2) {
      if (!Array.isArray(q.info) || q.info.length !== 4 || q.info.some((i) => typeof i !== 'string')) {
        throw new Error(`questions[${idx}] 信息题 info 必须是长度为 4 的字符串数组。`);
      }
      record.info = [q.info[0], q.info[1], q.info[2], q.info[3]];
    }

    const eq = toExportedQuestion(record);
    const issues = validateQuestionForExport(eq, availableMedia);
    const firstErr = issues.find((i) => i.severity === 'error');
    if (firstErr) {
      throw new Error(`questions[${idx}] (${eq.uid}) 校验失败：${firstErr.message}`);
    }

    for (const ref of collectQuestionMediaRefs(eq)) {
      usedMediaSet.add(ref);
    }
    questions.push(record);
    exportedQuestions.push(eq);
  }

  // 校验 manifest.media 列表（如存在）
  if (obj.media !== undefined) {
    if (!Array.isArray(obj.media)) {
      throw new Error('manifest.json 的 media 字段必须为数组。');
    }
    for (const item of obj.media) {
      if (!item || typeof item !== 'object') {
        throw new Error('manifest.media 条目必须为对象。');
      }
      const m = item as Record<string, unknown>;
      const rawName = asString(m.filename);
      const normName = normalizeImportedMediaRef(rawName);
      const sha = asString(m.sha256).toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(sha)) {
        throw new Error(`manifest.media sha256 非法：${rawName}`);
      }
      if (!normName.startsWith(sha + '.')) {
        throw new Error(`manifest.media 文件名与 sha256 不一致：${rawName}`);
      }
      if (typeof m.ext === 'string') {
        const normExt = normalizeMediaExt(m.ext);
        if (normExt !== extractExtFromFilename(normName)) {
          throw new Error(`manifest.media ext 与文件名后缀不一致：${rawName}`);
        }
      }
      const actual = availableMedia.get(normName);
      if (!actual) {
        warnings.push(`manifest.media 记录的 ${normName} 未出现在 zip media/ 目录中。`);
      } else if (actual.sha256 !== sha) {
        throw new Error(`manifest.media sha256 与实际文件不匹配：${normName}`);
      }
    }
  }

  const manifestMedia: ManifestMediaItem[] = Array.from(availableMedia.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([filename, meta]) => ({
      filename,
      sha256: meta.sha256,
      size: meta.size,
      ext: meta.ext,
      mime_type: EXT_TO_MIME[meta.ext],
    }));

  // 提醒未被引用的媒体文件
  for (const name of availableMedia.keys()) {
    if (!usedMediaSet.has(name)) {
      warnings.push(`媒体文件 ${name} 未被任何题目引用，已正常导入媒体库。`);
    }
  }

  const manifest: ResponderManifest = {
    schema_version: SCHEMA_VERSION,
    exported_at: asString(obj.exported_at, now),
    exporter: asString(obj.exporter).trim(),
    ...(typeof obj.notes === 'string' && obj.notes.trim() ? { notes: obj.notes.trim() } : {}),
    media: manifestMedia,
    questions: exportedQuestions,
  };

  return { manifest, questions, warnings };
}
