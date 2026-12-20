import { RichMath } from './RichMath.js';
import { useEffect, useRef, useState } from 'react';
import {
  CHOICE_LETTERS,
  QUESTION_LEVEL_LABELS,
  QUESTION_TYPE_LABELS,
} from '../../shared/constants.js';
import type { QuestionRecord, ValidationIssue } from '../../shared/types.js';
import { formatSeconds } from '../media/media-utils.js';

interface StagePreviewProps {
  question: QuestionRecord | null;
  mediaUrls: ReadonlyMap<string, string>;
  issues: readonly ValidationIssue[];
}

export function StagePreview({ question, mediaUrls, issues }: StagePreviewProps) {
  const [showAnswer, setShowAnswer] = useState(false);
  const [stageProfile, setStageProfile] = useState<'1920' | '1366'>('1920');
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLightboxUrl(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (!question) {
    return (
      <aside className="preview-pane">
        <div className="preview-toolbar">
          <span className="preview-title">16:9 大屏预览</span>
        </div>
        <div className="stage-bezel">
          <div className="stage-screen" style={{ alignItems: 'center', justifyContent: 'center' }}>
            <span style={{ color: 'var(--stage-muted)', fontSize: 13 }}>
              选择或新建题目后在此实时预览大屏效果
            </span>
          </div>
        </div>
      </aside>
    );
  }

  const stemImgUrl = question.image ? mediaUrls.get(question.image) : undefined;
  const audioUrl = question.audio ? mediaUrls.get(question.audio) : undefined;
  const optImages = question.option_images ?? ['', '', '', ''];
  const hasAnyOptionImage =
    question.type === 0 && optImages.some((name) => Boolean(name));

  const answerLetter = question.answer.trim().toUpperCase();
  const hasStemText = question.content.trim().length > 0;

  return (
    <aside className="preview-pane">
      <div className="preview-toolbar">
        <span className="preview-title">16:9 实时大屏预览</span>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <div className="segmented" aria-label="目标分辨率参考">
            <button
              type="button"
              className={`seg-btn${stageProfile === '1366' ? ' active' : ''}`}
              onClick={() => setStageProfile('1366')}
            >
              1366×768
            </button>
            <button
              type="button"
              className={`seg-btn${stageProfile === '1920' ? ' active' : ''}`}
              onClick={() => setStageProfile('1920')}
            >
              1920×1080
            </button>
          </div>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setShowAnswer((v) => !v)}
          >
            {showAnswer ? '隐藏答案' : '显示答案'}
          </button>
        </div>
      </div>

      <div className="stage-bezel">
        <div className="stage-screen" data-profile={stageProfile}>
          <div className="stage-topbar">
            <span>
              {QUESTION_TYPE_LABELS[question.type]} · 难度 {QUESTION_LEVEL_LABELS[question.level]}
            </span>
            <span>
              {question.status === 'draft' ? '草稿（待复核）' : '就绪'}
            </span>
          </div>

          <div className="stage-body" tabIndex={0} role="region" aria-label="舞台题目内容，可滚动查看完整题目">
            {/* 题干 + 图片（纯图题干居中大图，图文并排） */}
            {(hasStemText || stemImgUrl) && (
              <div className="stage-stem-row">
                {hasStemText && (
                  <div className="stage-stem-text"><RichMath text={question.content} /></div>
                )}
                {stemImgUrl && (
                  <button
                    type="button"
                    className={`stage-stem-img-btn${hasStemText ? '' : ' full'}`}
                    title="点击放大查看图片"
                    onClick={() => setLightboxUrl(stemImgUrl)}
                  >
                    <img src={stemImgUrl} alt="题干图片" />
                  </button>
                )}
              </div>
            )}

            {/* 音频控制条（按 audio_start / audio_end 试听） */}
            {audioUrl && (
              <div className="stage-audio-bar">
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ flexShrink: 0, height: 24, fontSize: 11 }}
                  onClick={() => {
                    const el = audioRef.current;
                    if (!el) return;
                    el.currentTime = Math.max(0, question.audio_start);
                    void el.play().catch(() => {});
                  }}
                >
                  播放片段
                </button>
                <audio
                  ref={audioRef}
                  controls
                  preload="metadata"
                  src={audioUrl}
                  onTimeUpdate={(e) => {
                    if (
                      question.audio_end > 0 &&
                      e.currentTarget.currentTime >= question.audio_end
                    ) {
                      e.currentTarget.pause();
                    }
                  }}
                />
                {(question.audio_start > 0 || question.audio_end > 0) && (
                  <span className="mono" style={{ fontSize: 10, color: 'var(--stage-muted)', whiteSpace: 'nowrap' }}>
                    {formatSeconds(question.audio_start)}–
                    {question.audio_end > 0 ? formatSeconds(question.audio_end) : '结尾'}
                  </span>
                )}
              </div>
            )}

            {/* 选择题：仅在任一选项含图片时自动切换 2×2 网格 */}
            {question.type === 0 && (
              <div className={hasAnyOptionImage ? 'stage-options-grid' : 'stage-options-list'}>
                {CHOICE_LETTERS.map((letter, idx) => {
                  const optText = question.options?.[idx] ?? '';
                  const imgName = optImages[idx] ?? '';
                  const imgUrl = imgName ? mediaUrls.get(imgName) : undefined;
                  const isAns = showAnswer && answerLetter === letter;
                  const isPureImg = Boolean(imgName) && !optText.trim();

                  return (
                    <div
                      key={letter}
                      className={`stage-opt${hasAnyOptionImage ? ' grid-card' : ''}${isAns ? ' is-answer' : ''}`}
                    >
                      <span className="stage-opt-key">{letter}</span>
                      {imgUrl && (
                        <button
                          type="button"
                          className={`stage-opt-img-btn${isPureImg ? ' pure-img' : ''}`}
                          title={`点击放大选项 ${letter} 图片`}
                          onClick={() => setLightboxUrl(imgUrl)}
                        >
                          <img src={imgUrl} alt={`选项 ${letter} 图片`} />
                        </button>
                      )}
                      {optText.trim() && (
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          <RichMath text={optText} />
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* 信息题：始终保持垂直 4 条线索单列 */}
            {question.type === 2 && (
              <div className="stage-info-list">
                {(question.info ?? ['', '', '', '']).map((clue, idx) => (
                  <div key={idx} className="stage-info-item">
                    {clue ? <RichMath text={clue} /> : `（第 ${idx + 1} 条线索待填写）`}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="stage-footer">
            <span>
              {question.tags.length > 0 ? question.tags.join(' / ') : 'Responder 舞台视图'}
            </span>
            {showAnswer ? (
              <span className="stage-answer-reveal">答案：{question.answer ? <RichMath text={question.answer} compact /> : '（未填）'}</span>
            ) : (
              <span>不展示内部 notes</span>
            )}
          </div>
        </div>
      </div>

      <div className="validation-box">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong>当前题目合规校验</strong>
          <span className="field-hint mono">{question.uid.slice(0, 8)}</span>
        </div>
        {issues.length === 0 ? (
          <span style={{ color: 'var(--ready)' }}>符合 Responder schema_version: 1 导出规范。</span>
        ) : (
          <ul style={{ margin: 0, paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 4 }}>
            {issues.map((issue, idx) => (
              <li
                key={idx}
                style={{ color: issue.severity === 'error' ? 'var(--danger)' : 'var(--draft)' }}
              >
                {issue.message}
              </li>
            ))}
          </ul>
        )}
      </div>

      {lightboxUrl && (
        <div
          className="lightbox-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="图片放大预览"
          onClick={() => setLightboxUrl(null)}
        >
          <img
            src={lightboxUrl}
            alt="放大预览"
            className="lightbox-img"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}
    </aside>
  );
}
