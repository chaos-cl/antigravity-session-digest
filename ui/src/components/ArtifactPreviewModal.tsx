import React, { useEffect, useState } from 'react';
import type { DeliverableArtifact } from '../../../src/core/types';
import { mcpBridge } from '../mcp-bridge';
import { formatBytes } from '../utils/format';

interface Props {
  artifact: DeliverableArtifact;
  onClose: () => void;
}

export const ArtifactPreviewModal: React.FC<Props> = ({ artifact, onClose }) => {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [content, setContent] = useState<Record<string, unknown> | null>(null);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError('');
    mcpBridge
      .readDeliverable(artifact.path)
      .then((res) => {
        if (!alive) return;
        setContent(res);
        setLoading(false);
      })
      .catch((err) => {
        if (!alive) return;
        setError(err instanceof Error ? err.message : String(err));
        setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [artifact.path]);

  const handleOpenInSidePane = async () => {
    const ok = await mcpBridge.openFileInSidePane(artifact.path);
    if (ok) onClose();
  };

  return (
    <div className="sd-modal-backdrop" onClick={onClose}>
      <div className="sd-modal" onClick={(e) => e.stopPropagation()}>
        <div className="sd-modal-header">
          <div style={{ minWidth: 0 }}>
            <div style={{ fontWeight: 700, fontSize: 13.5 }}>{artifact.name}</div>
            <div style={{ fontSize: 11, color: 'var(--text-tertiary)', wordBreak: 'break-all' }}>
              {artifact.path} · {formatBytes(artifact.sizeBytes)}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="sd-btn" onClick={handleOpenInSidePane}>
              在 IDE 侧栏打开
            </button>
            <button className="sd-btn sd-btn-icon" onClick={onClose}>
              ✕
            </button>
          </div>
        </div>
        <div className="sd-modal-body">
          {loading ? (
            <div style={{ color: 'var(--text-tertiary)' }}>正在读取产物内容…</div>
          ) : error ? (
            <div style={{ color: 'var(--danger)' }}>{error}</div>
          ) : content?.kind === 'image' && typeof content.dataUrl === 'string' ? (
            <div style={{ textAlign: 'center' }}>
              <img
                src={content.dataUrl}
                alt={artifact.name}
                style={{ maxWidth: '100%', maxHeight: '65vh', borderRadius: 8, border: '1px solid var(--border-primary)' }}
              />
            </div>
          ) : content?.kind === 'binary' ? (
            <div style={{ color: 'var(--text-secondary)' }}>{String(content.message || 'Binary file')}</div>
          ) : (
            <div>
              {Boolean(content?.truncated) && (
                <div style={{ fontSize: 11, color: 'var(--warning)', marginBottom: 8 }}>
                  仅展示前 128 KB 内容，完整文件请点击“在 IDE 侧栏打开”。
                </div>
              )}
              <pre className="sd-code-pre">{String(content?.text || '')}</pre>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
