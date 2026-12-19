export const SCHEMA_VERSION = 1;

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB
export const IMAGE_COMPRESS_SUGGEST_BYTES = 2 * 1024 * 1024; // 2 MB
export const IMAGE_COMPRESS_SUGGEST_DIMENSION = 1920;

export const MAX_AUDIO_BYTES = 50 * 1024 * 1024; // 50 MB
export const AUDIO_LARGE_WAV_WARN_BYTES = 8 * 1024 * 1024; // 8 MB

export const MAX_ZIP_BYTES = 1024 * 1024 * 1024; // 1 GB
export const MAX_MANIFEST_BYTES = 32 * 1024 * 1024; // 32 MB
export const MAX_NON_MEDIA_RATIO = 100; // 100:1 max compression ratio on non-media entries
export const MAX_ZIP_ENTRIES = 10000;
export const MAX_TOTAL_UNCOMPRESSED_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB safety ceiling

export const MAX_CONTENT_BYTES = 16 * 1024; // 16 KB
export const MAX_ANSWER_BYTES = 4 * 1024; // 4 KB
export const MAX_OPTION_BYTES = 4 * 1024; // 4 KB
export const MAX_INFO_BYTES = 4 * 1024; // 4 KB
export const MAX_TAGS = 16;
export const MAX_TAG_BYTES = 64;
export const MAX_AUTHOR_BYTES = 64;
export const MAX_EXPORTER_BYTES = 64;
export const MAX_NOTES_BYTES = 8192;
export const MAX_EXPORT_NOTES_BYTES = 4096;

export const MEDIA_FILENAME_IMPORT_REGEX =
  /^[0-9a-f]{64}\.(png|jpg|jpeg|webp|gif|mp3|wav|ogg|m4a)$/;

export const MEDIA_FILENAME_CANONICAL_REGEX =
  /^[0-9a-f]{64}\.(png|jpg|webp|gif|mp3|wav|ogg|m4a)$/;

export const UUID_V4_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const IMAGE_EXTENSIONS = ['png', 'jpg', 'webp', 'gif'] as const;
export const AUDIO_EXTENSIONS = ['mp3', 'wav', 'ogg', 'm4a'] as const;
export const CANONICAL_MEDIA_EXTENSIONS = [
  ...IMAGE_EXTENSIONS,
  ...AUDIO_EXTENSIONS,
] as const;

export type CanonicalMediaExt = (typeof CANONICAL_MEDIA_EXTENSIONS)[number];
export type ImageExt = (typeof IMAGE_EXTENSIONS)[number];
export type AudioExt = (typeof AUDIO_EXTENSIONS)[number];
export type MediaKind = 'image' | 'audio';

export const STORE_EXTENSIONS = new Set<string>([
  'png',
  'jpg',
  'webp',
  'gif',
  'mp3',
  'ogg',
  'm4a',
]);

export const DEFLATE_EXTENSIONS = new Set<string>(['wav']);

export const IMAGE_EXT_SET = new Set<string>(IMAGE_EXTENSIONS);
export const AUDIO_EXT_SET = new Set<string>(AUDIO_EXTENSIONS);

export const EXT_TO_MIME: Record<CanonicalMediaExt, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
};

export const QUESTION_TYPE_LABELS: Record<0 | 1 | 2, string> = {
  0: '选择题',
  1: '填空题',
  2: '信息题',
};

export const QUESTION_LEVEL_LABELS: Record<0 | 1 | 2 | 3, string> = {
  0: '未定',
  1: '易',
  2: '中',
  3: '难',
};

export const CHOICE_LETTERS = ['A', 'B', 'C', 'D'] as const;

export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}
