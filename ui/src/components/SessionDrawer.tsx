import React, { useEffect, useMemo, useState } from 'react';
import type { DeliverableArtifact, PhaseCompletionStatus, SessionDigest, WorkPhase } from '../../../src/core/types';
import { mcpBridge } from '../mcp-bridge';
import {
  CATEGORY_LABELS,
  formatBytes,
  formatDuration,
  formatTimeRange,
  formatTokens,
  KIND_ICON,
  type Lang,
} from '../utils/format';

interface Props {
  sessionId: string;
  lang: Lang;
  onClose: () => void;
  onUpdated: (digest: SessionDigest) => void;
  onPreviewArtifact: (artifact: DeliverableArtifact) => void;
  onToast: (msg: string) => void;
}

type DrawerTab = 'timeline' | 'deliverables' | 'versions' | 'edit';
type DelivFilter = 'all' | 'docs' | 'webAndImages' | 'code' | 'other';

const STATUS_META: Record<PhaseCompletionStatus, { zh: string; en: string; icon: string }> = {
  completed: { zh: '已完成', en: 'Completed', icon: '✅' },
  iterated: { zh: '迭代修复', en: 'Iterated/Fixed', icon: '🔧' },
  in_progress: { zh: '进行中', en: 'In Progress', icon: '🔄' },
  follow_up: { zh: '待跟进', en: 'Follow-up', icon: '⏳' },
};

export const SessionDrawer: React.FC<Props> = ({
  sessionId,
  lang,
  onClose,
  onUpdated,
  onPreviewArtifact,
  onToast,
}) => {
  const [digest, setDigest] = useState<SessionDigest | null>(null);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<DrawerTab>('timeline');
  const [delivFilter, setDelivFilter] = useState<DelivFilter>('all');

  const [editTitle, setEditTitle] = useState('');
  const [editVersion, setEditVersion] = useState('');
  const [editSummary, setEditSummary] = useState('');
  const [editTags, setEditTags] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setTab('timeline');
    setDelivFilter('all');
    mcpBridge
      .fetchSessionDetail(sessionId)
      .then((d) => {
        if (!alive) return;
        setDigest(d);
        setEditTitle(d.title);
        setEditVersion(d.versionTag);
        setEditSummary(d.summary);
        setEditTags(d.tags.join(', '));
        setEditNotes(d.notes || '');
        setLoading(false);
      })
      .catch(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [sessionId]);

  const phasesByDate = useMemo(() => {
    if (!digest?.phases) return [];
    const groups: { dateKey: string; items: WorkPhase[] }[] = [];
    const map = new Map<string, WorkPhase[]>();
    for (const p of digest.phases) {
      const list = map.get(p.dateKey) || [];
      list.push(p);
      map.set(p.dateKey, list);
    }
    for (const [dateKey, items] of map.entries()) {
      groups.push({ dateKey, items });
    }
    return groups;
  }, [digest]);

  const filteredDeliverables = useMemo(() => {
    if (!digest) return [];
    if (delivFilter === 'all') return digest.deliverables;
    return digest.deliverables.filter((d) => {
      if (delivFilter === 'docs') return d.kind === 'markdown' || d.kind === 'document';
      if (delivFilter === 'webAndImages') return d.kind === 'web' || d.kind === 'image';
      if (delivFilter === 'code') return d.kind === 'code';
      return d.kind === 'other';
    });
  }, [digest, delivFilter]);

  const handleToggleFlag = async (key: 'starred' | 'pinned' | 'archived') => {
    if (!digest) return;
    const updated = await mcpBridge.updateSession(digest.conversationId, { [key]: !digest[key] });
    setDigest(updated);
    onUpdated(updated);
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!digest) return;
    setSaving(true);
    try {
      const tags = editTags
        .split(/[,，]/)
        .map((t) => t.trim())
        .filter(Boolean);
      const updated = await mcpBridge.updateSession(digest.conversationId, {
        title: editTitle,
        versionTag: editVersion,
        summary: editSummary,
        tags,
        notes: editNotes,
      });
      setDigest(updated);
      onUpdated(updated);
      setTab('timeline');
      onToast(lang === 'zh' ? '已保存自定义摘要与版本标签' : 'Saved digest changes');
    } finally {
      setSaving(false);
    }
  };

  const handleCopyLink = async () => {
    if (!digest) return;
    await navigator.clipboard?.writeText(`[${digest.title}](conversation://${digest.conversationId})`);
    onToast(lang === 'zh' ? '已复制会话跳转链接' : 'Copied conversation link');
  };

  const handleAiRefine = async () => {
    if (!digest) return;
    const sent = await mcpBridge.sendAiRefineMessage(digest.conversationId, digest.title);
    if (sent) {
      onToast(lang === 'zh' ? '已向当前对话发送 AI 精炼指令' : 'Sent AI refine prompt');
    } else {
      const prompt = `请使用 get_session_digest(conversationId="${digest.conversationId}", includeExcerpt=true) 读取分阶段需求与产物，并用 save_session_digest 保存精炼后的四要素摘要与版本演进。`;
      await navigator.clipboard?.writeText(prompt);
      onToast(lang === 'zh' ? '已复制精炼指令到剪贴板' : 'Copied AI refine prompt');
    }
  };

  const handleAttachContext = async () => {
    if (!digest) return;
    const ok = await mcpBridge.attachSessionToModelContext(digest);
    if (ok) onToast(lang === 'zh' ? '已附加上下文到当前对话' : 'Attached context');
  };

  return (
    <aside className="sd-drawer">
      <div className="sd-drawer-header">
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 13.5, fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {digest ? digest.title : lang === 'zh' ? '会话详情' : 'Session Detail'}
          </div>
          {digest && (
            <div style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
              {digest.projectName} · <span className="sd-badge sd-badge-iter">Iter #{digest.iterationNumber}</span>{' '}
              <span className="sd-badge sd-badge-ver">{digest.versionTag}</span>
            </div>
          )}
        </div>
        <button className="sd-btn sd-btn-icon" onClick={onClose}>
          ✕
        </button>
      </div>

      {/* Navigation Tabs */}
      {digest && (
        <div className="sd-drawer-tabs">
          <button
            className={`sd-drawer-tab ${tab === 'timeline' ? 'active' : ''}`}
            onClick={() => setTab('timeline')}
          >
            🕒 时间线与需求 ({digest.phaseCount || 0})
          </button>
          <button
            className={`sd-drawer-tab ${tab === 'deliverables' ? 'active' : ''}`}
            onClick={() => setTab('deliverables')}
          >
            📦 交付产物 ({digest.deliverables.length})
          </button>
          <button
            className={`sd-drawer-tab ${tab === 'versions' ? 'active' : ''}`}
            onClick={() => setTab('versions')}
          >
            🏷 版本与迭代
          </button>
          <button
            className={`sd-drawer-tab ${tab === 'edit' ? 'active' : ''}`}
            onClick={() => setTab('edit')}
          >
            ✎ 编辑
          </button>
        </div>
      )}

      {loading || !digest ? (
        <div className="sd-drawer-body">
          <div style={{ color: 'var(--text-tertiary)' }}>
            {loading ? (lang === 'zh' ? '正在加载会话明细…' : 'Loading…') : 'Not found'}
          </div>
        </div>
      ) : (
        <div className="sd-drawer-body">
          {/* Quick Action Strip */}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
            <button className="sd-btn" onClick={() => handleToggleFlag('starred')}>
              {digest.starred ? '★ 已星标' : '☆ 星标'}
            </button>
            <button className="sd-btn" onClick={() => handleToggleFlag('pinned')}>
              {digest.pinned ? '📌 已置顶' : '📌 置顶'}
            </button>
            <button className="sd-btn" onClick={() => handleToggleFlag('archived')}>
              {digest.archived ? '📦 已归档' : '📦 归档'}
            </button>
            <button className="sd-btn sd-btn-primary" onClick={handleAiRefine}>
              ✨ AI 深度精炼
            </button>
            {mcpBridge.canUpdateContext() && (
              <button className="sd-btn" onClick={handleAttachContext}>
                📎 引用
              </button>
            )}
            <button className="sd-btn" onClick={handleCopyLink}>
              🔗 链接
            </button>
          </div>

          {/* Compact Overview Card */}
          <div className="sd-block">
            <div className="sd-block-title" style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span>全局概览 · 跨 {digest.spanDays} 天</span>
              <span className={`sd-badge sd-badge-${digest.digestSource}`}>
                {digest.digestSource === 'ai' ? 'AI精炼' : digest.digestSource === 'manual' ? '已编辑' : '自动'}
              </span>
            </div>

            <div className="sd-hero-grid" style={{ marginBottom: 8 }}>
              <div className="sd-hero-cell">
                <div className="sd-hero-label">累计活跃</div>
                <div className="sd-hero-val">{formatDuration(digest.activeDurationMs, lang)}</div>
              </div>
              <div className="sd-hero-cell">
                <div className="sd-hero-label">需求阶段</div>
                <div className="sd-hero-val">{digest.phaseCount} 阶段 / {digest.turnCount} 轮</div>
              </div>
              <div className="sd-hero-cell">
                <div className="sd-hero-label">完成与修复</div>
                <div className="sd-hero-val">
                  {digest.completionStats.completed}完 · {digest.completionStats.iterated}修
                </div>
              </div>
              <div className="sd-hero-cell">
                <div className="sd-hero-label">交付产物</div>
                <div className="sd-hero-val">{digest.deliverables.length} 项</div>
              </div>
            </div>

            <div style={{ fontSize: 12.5, color: 'var(--text-primary)', lineHeight: 1.6 }}>
              {digest.summary}
            </div>

            <div style={{ marginTop: 8, fontSize: 11, color: 'var(--text-tertiary)', display: 'flex', flexWrap: 'wrap', gap: 10 }}>
              <span>🕒 {new Date(digest.startedAt).toLocaleString('zh-CN', { hour12: false })} ~ {new Date(digest.updatedAt).toLocaleString('zh-CN', { hour12: false })}</span>
              <span>🏷 {CATEGORY_LABELS[digest.category]?.[lang] || digest.category}</span>
              <span>⚡ {formatTokens(digest.inputTokens + digest.outputTokens)} tokens</span>
            </div>
          </div>

          {/* TAB 1: Timeline & Requirements */}
          {tab === 'timeline' && (
            <div>
              {phasesByDate.length === 0 ? (
                <div className="sd-block" style={{ color: 'var(--text-tertiary)' }}>
                  暂无可分段的用户交互记录。
                </div>
              ) : (
                phasesByDate.map((grp) => (
                  <div key={grp.dateKey} className="sd-phase-day">
                    <div className="sd-phase-day-label">
                      <span>📅 {grp.dateKey}</span>
                      <span style={{ color: 'var(--text-tertiary)', fontWeight: 500 }}>
                        ({grp.items.length} 阶段)
                      </span>
                      <div className="sd-date-line" />
                    </div>
                    <div className="sd-phase-rail">
                      {grp.items.map((ph) => {
                        const meta = STATUS_META[ph.completionStatus];
                        return (
                          <div key={ph.phaseIndex} className="sd-phase-card">
                            <span className={`sd-phase-dot ${ph.completionStatus}`} />
                            <div className="sd-phase-head">
                              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                <span className="sd-badge sd-badge-iter">阶段 {ph.phaseIndex}</span>
                                <strong style={{ fontSize: 12.5 }}>{ph.title}</strong>
                                {ph.versionLabel && (
                                  <span className="sd-badge sd-badge-ver">{ph.versionLabel}</span>
                                )}
                              </div>
                              <span className={`sd-status-pill sd-status-${ph.completionStatus}`}>
                                {meta.icon} {meta[lang]}
                              </span>
                            </div>

                            <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginBottom: 4 }}>
                              🕒 {formatTimeRange(ph.startedAt, ph.endedAt)} · 活跃 {formatDuration(ph.activeDurationMs, lang)} · {ph.turnCount} 轮
                              {ph.stepsProgress ? ` · 清单 ${ph.stepsProgress.done}/${ph.stepsProgress.total}` : ''}
                            </div>

                            <div className="sd-kv-row">
                              <span className="sd-kv-tag req">需求</span>
                              <div style={{ color: 'var(--text-primary)' }}>
                                {ph.requirement}
                                {ph.subRequirements.length > 0 && (
                                  <ul style={{ margin: '4px 0 0', paddingLeft: 16, color: 'var(--text-secondary)', fontSize: 11.5 }}>
                                    {ph.subRequirements.map((sr, i) => (
                                      <li key={i}>{sr}</li>
                                    ))}
                                  </ul>
                                )}
                              </div>
                            </div>

                            <div className="sd-kv-row">
                              <span className="sd-kv-tag done">完成</span>
                              <div style={{ color: 'var(--text-secondary)' }}>{ph.outcome}</div>
                            </div>

                            {ph.deliverables.length > 0 && (
                              <div className="sd-kv-row">
                                <span className="sd-kv-tag deliv">交付</span>
                                <div className="sd-deliverable-pills">
                                  {ph.deliverables.map((d, idx) => (
                                    <button
                                      key={`${d.path}-${idx}`}
                                      className="sd-file-pill"
                                      onClick={() => onPreviewArtifact(d)}
                                      title={d.purpose ? `${d.relativePath}\n${d.purpose}` : d.path}
                                    >
                                      <span className="sd-kind-tag">{d.action === 'created' ? '新' : '改'}</span>
                                      {d.name}
                                    </button>
                                  ))}
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))
              )}
            </div>
          )}

          {/* TAB 2: Categorized Deliverables with Purpose */}
          {tab === 'deliverables' && (
            <div className="sd-block">
              <div className="sd-deliv-cat-bar">
                <button
                  className={`sd-chip ${delivFilter === 'all' ? 'active' : ''}`}
                  onClick={() => setDelivFilter('all')}
                >
                  全部 ({digest.deliverableStats.total})
                </button>
                <button
                  className={`sd-chip ${delivFilter === 'docs' ? 'active' : ''}`}
                  onClick={() => setDelivFilter('docs')}
                >
                  📄 文档报告 ({digest.deliverableStats.docs})
                </button>
                <button
                  className={`sd-chip ${delivFilter === 'webAndImages' ? 'active' : ''}`}
                  onClick={() => setDelivFilter('webAndImages')}
                >
                  🌐 页面与图表 ({digest.deliverableStats.webAndImages})
                </button>
                <button
                  className={`sd-chip ${delivFilter === 'code' ? 'active' : ''}`}
                  onClick={() => setDelivFilter('code')}
                >
                  💻 脚本代码 ({digest.deliverableStats.code})
                </button>
              </div>

              {filteredDeliverables.length === 0 ? (
                <div style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>此分类下暂无交付产物。</div>
              ) : (
                filteredDeliverables.map((art, i) => (
                  <div key={`${art.path}-${i}`} className="sd-artifact-row">
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <span className="sd-kind-tag">{KIND_ICON[art.kind] || 'FILE'}</span>
                        <span style={{ fontWeight: 600, fontSize: 12 }} title={art.path}>
                          {art.relativePath}
                        </span>
                        {art.phaseIndexes && art.phaseIndexes.length > 1 ? (
                          <span className="sd-badge sd-badge-ver">
                            迭代 {art.phaseIndexes.length} 次
                          </span>
                        ) : art.phaseIndexes?.length === 1 ? (
                          <span className="sd-badge sd-badge-auto">阶段 {art.phaseIndexes[0]}</span>
                        ) : null}
                      </div>
                      {art.purpose && (
                        <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 2 }}>
                          {art.purpose}
                        </div>
                      )}
                      <div style={{ fontSize: 10.5, color: 'var(--text-tertiary)', marginTop: 2 }}>
                        {art.source === 'brain' ? '会话产物' : art.action === 'created' ? '新建' : '修改'} · {formatBytes(art.sizeBytes)} · {new Date(art.modifiedAt).toLocaleString('zh-CN', { hour12: false })}
                      </div>
                    </div>
                    <button className="sd-btn sd-btn-icon" onClick={() => onPreviewArtifact(art)}>
                      查看
                    </button>
                  </div>
                ))
              )}
            </div>
          )}

          {/* TAB 3: Version & Iteration Progression */}
          {tab === 'versions' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div className="sd-block">
                <div className="sd-block-title">版本与阶段演进链 ({digest.versionTag})</div>
                {digest.versionProgression.length === 0 ? (
                  <div style={{ color: 'var(--text-tertiary)', fontSize: 12 }}>暂无阶段演进记录。</div>
                ) : (
                  <ul className="sd-list">
                    {digest.versionProgression.map((step, i) => (
                      <li key={i}>{step}</li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="sd-block">
                <div className="sd-block-title">
                  跨阶段迭代演进的产物 ({digest.iteratedDeliverables.length})
                </div>
                {digest.iteratedDeliverables.length === 0 ? (
                  <div style={{ color: 'var(--text-tertiary)', fontSize: 12 }}>
                    当前会话暂无跨多阶段重复更新的文件。
                  </div>
                ) : (
                  digest.iteratedDeliverables.map((it) => (
                    <div key={it.path} style={{ marginBottom: 8, fontSize: 12 }}>
                      <div style={{ fontWeight: 600 }}>
                        <code>{it.name}</code>{' '}
                        <span className="sd-badge sd-badge-ver">{it.versionCount} 个版本阶段</span>
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>
                        {it.history
                          .map((h) => `阶段${h.phaseIndex}(${h.action === 'created' ? '新建' : '更新'})`)
                          .join(' → ')}
                      </div>
                    </div>
                  ))
                )}
              </div>

              <div className="sd-block">
                <div className="sd-block-title">关联 Git 提交 ({digest.gitCommits.length})</div>
                {digest.gitCommits.length === 0 ? (
                  <div style={{ color: 'var(--text-tertiary)', fontSize: 12 }}>
                    该时间窗口内未检测到工作区 Git 提交{digest.gitBranch ? `（当前分支：${digest.gitBranch}）` : ''}。
                  </div>
                ) : (
                  <ul className="sd-list">
                    {digest.gitCommits.map((c) => (
                      <li key={c.hash}>
                        <code>{c.shortHash}</code>{' '}
                        {c.tags.length > 0 && <span className="sd-badge sd-badge-ver">{c.tags.join(', ')}</span>}{' '}
                        {c.subject}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}

          {/* TAB 4: Edit & Notes */}
          {tab === 'edit' && (
            <form className="sd-block" onSubmit={handleSaveEdit} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div className="sd-block-title">编辑摘要、版本号与备注</div>
              <label style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                标题
                <input
                  className="sd-input"
                  style={{ width: '100%', marginTop: 3 }}
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                />
              </label>
              <label style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                版本 / 里程碑标签
                <input
                  className="sd-input"
                  style={{ width: '100%', marginTop: 3 }}
                  value={editVersion}
                  onChange={(e) => setEditVersion(e.target.value)}
                />
              </label>
              <label style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                全局摘要
                <textarea
                  className="sd-textarea"
                  rows={5}
                  style={{ width: '100%', marginTop: 3 }}
                  value={editSummary}
                  onChange={(e) => setEditSummary(e.target.value)}
                />
              </label>
              <label style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                标签（逗号分隔）
                <input
                  className="sd-input"
                  style={{ width: '100%', marginTop: 3 }}
                  value={editTags}
                  onChange={(e) => setEditTags(e.target.value)}
                />
              </label>
              <label style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                备注 / 后续待办
                <textarea
                  className="sd-textarea"
                  rows={3}
                  style={{ width: '100%', marginTop: 3 }}
                  value={editNotes}
                  onChange={(e) => setEditNotes(e.target.value)}
                />
              </label>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                <button type="button" className="sd-btn" onClick={() => setTab('timeline')}>
                  取消
                </button>
                <button type="submit" className="sd-btn sd-btn-primary" disabled={saving}>
                  {saving ? '保存中…' : '保存修改'}
                </button>
              </div>
            </form>
          )}

          <div style={{ fontSize: 11, color: 'var(--text-tertiary)', fontFamily: 'var(--mono)' }}>
            ID: {digest.conversationId}
          </div>
        </div>
      )}
    </aside>
  );
};
