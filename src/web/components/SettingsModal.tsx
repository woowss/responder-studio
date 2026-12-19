import { useState } from 'react';
import type { ClientAiConfig, PublicServerConfig } from '../../shared/types.js';
import { OFFLINE_BUILD } from '../api/ai-client.js';

interface SettingsModalProps {
  nickname: string;
  accessCode: string;
  clientAiConfig: ClientAiConfig | null;
  serverConfig: PublicServerConfig;
  mediaCount: number;
  onSaveNickname: (name: string) => void;
  onSaveAccessCode: (code: string) => void;
  onSaveClientAi: (cfg: ClientAiConfig | null) => void;
  onCleanupUnusedMedia: () => Promise<number>;
  onClose: () => void;
  onNotify: (msg: string) => void;
}

export function SettingsModal({
  nickname,
  accessCode,
  clientAiConfig,
  serverConfig,
  mediaCount,
  onSaveNickname,
  onSaveAccessCode,
  onSaveClientAi,
  onCleanupUnusedMedia,
  onClose,
  onNotify,
}: SettingsModalProps) {
  const [nameDraft, setNameDraft] = useState(nickname);
  const [codeDraft, setCodeDraft] = useState(accessCode);
  const [endpoint, setEndpoint] = useState(clientAiConfig?.endpoint ?? '');
  const [model, setModel] = useState(clientAiConfig?.model ?? '');
  const [apiKey, setApiKey] = useState(clientAiConfig?.apiKey ?? '');
  const [cleaning, setCleaning] = useState(false);

  const allowByok = serverConfig.allowClientAiConfig || OFFLINE_BUILD;

  function saveAll() {
    onSaveNickname(nameDraft.trim());
    onSaveAccessCode(codeDraft.trim());
    if (allowByok) {
      if (endpoint.trim() && model.trim()) {
        onSaveClientAi({
          endpoint: endpoint.trim(),
          model: model.trim(),
          apiKey: apiKey.trim(),
        });
      } else {
        onSaveClientAi(null);
      }
    }
    onNotify('设置已保存在本地浏览器。');
    onClose();
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="工作台设置" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>工作台设置（仅存本地浏览器）</h2>
          <button type="button" className="btn btn-sm btn-ghost" onClick={onClose}>
            关闭
          </button>
        </div>

        <div className="modal-body">
          <label className="field">
            <span className="field-label">出题人昵称（自动写入 author / updated_by / exporter）</span>
            <input
              className="input"
              placeholder="例如：Alice"
              value={nameDraft}
              onChange={(e) => setNameDraft(e.target.value)}
            />
          </label>

          {serverConfig.requiresAccessCode && (
            <label className="field">
              <span className="field-label">站点共享访问口令（用于保护 AI 额度）</span>
              <input
                className="input"
                type="password"
                placeholder="向管理员获取访问口令"
                value={codeDraft}
                onChange={(e) => setCodeDraft(e.target.value)}
              />
            </label>
          )}

          <div className="field" style={{ borderTop: '1px solid var(--border)', paddingTop: 12 }}>
            <div className="field-head">
              <span className="field-label">自定义 OpenAI-Compatible AI 配置（BYOK）</span>
              <span className={`badge ${allowByok ? 'ready' : ''}`}>
                {OFFLINE_BUILD ? '离线直连' : allowByok ? '服务端已允许' : '管理员未开启'}
              </span>
            </div>
            <div className="field-hint">
              {serverConfig.aiEnabled
                ? `服务端已默认启用托管 AI（模型提示：${serverConfig.defaultModelHint ?? '已配置'}），留空下方配置即可直接使用。`
                : '服务端未默认配置全局 AI 密钥。'}
              {allowByok
                ? ' 密钥仅保存在当前浏览器 localStorage 中，绝不落盘到服务端日志。'
                : ' 如需允许同学自带 API Key，请联系运维将环境变量 ALLOW_CLIENT_AI_CONFIG 设为 true。'}
            </div>

            {allowByok && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 6 }}>
                <input
                  className="input"
                  placeholder="Base URL 或完整接口（如 https://api.deepseek.com/v1）"
                  value={endpoint}
                  onChange={(e) => setEndpoint(e.target.value)}
                />
                <input
                  className="input"
                  placeholder="模型名称（如 deepseek-chat / gpt-4o-mini / qwen-plus）"
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                />
                <input
                  className="input"
                  type="password"
                  placeholder="API Key（可选，如无鉴权接口可留空）"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                />
                <div className="field-hint">
                  注意：服务端代理模式强制拦截内网/回环/云元数据地址，且默认仅允许 https://。
                </div>
              </div>
            )}
          </div>

          <div className="field" style={{ borderTop: '1px solid var(--border)', paddingTop: 12 }}>
            <div className="field-head">
              <span className="field-label">本地 IndexedDB 媒体缓存（当前 {mediaCount} 个文件）</span>
              <button
                type="button"
                className="btn btn-sm"
                disabled={cleaning}
                onClick={async () => {
                  setCleaning(true);
                  try {
                    const removed = await onCleanupUnusedMedia();
                    onNotify(removed > 0 ? `已清理 ${removed} 个未被任何题目引用的缓存媒体。` : '没有未引用的多余媒体。');
                  } finally {
                    setCleaning(false);
                  }
                }}
              >
                清理未引用媒体
              </button>
            </div>
          </div>
        </div>

        <div className="modal-footer">
          <button type="button" className="btn" onClick={onClose}>
            取消
          </button>
          <button type="button" className="btn btn-primary" onClick={saveAll}>
            保存设置
          </button>
        </div>
      </div>
    </div>
  );
}
