import React, { useEffect, useMemo, useState } from 'react';
import type {
  DashboardPayload,
  DeliverableArtifact,
  ProjectSummary,
  SessionCardView,
  SessionDigest,
} from '../../src/core/types';
import { mcpBridge } from './mcp-bridge';
import {
  CATEGORY_LABELS,
  formatDateGroup,
  formatDuration,
  formatRelativeTime,
  formatTimeRange,
  KIND_ICON,
  type Lang,
} from './utils/format';
import { SessionDrawer } from './components/SessionDrawer';
import { ArtifactPreviewModal } from './components/ArtifactPreviewModal';

type ViewMode = 'timeline' | 'versions' | 'cards';
type TimeRange = 'all' | 'today' | '7d' | '30d';

export const App: React.FC = () => {
  const [lang, setLang] = useState<Lang>('zh');
  const [payload, setPayload] = useState<DashboardPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');

  const [selectedProjectId, setSelectedProjectId] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [viewMode, setViewMode] = useState<ViewMode>('timeline');
  const [timeRange, setTimeRange] = useState<TimeRange>('all');
  const [category, setCategory] = useState<string>('all');

  const [onlyStarred, setOnlyStarred] = useState(false);
  const [onlyDeliverables, setOnlyDeliverables] = useState(false);
  const [onlyVersioned, setOnlyVersioned] = useState(false);
  const [includeArchived, setIncludeArchived] = useState(false);
  const [includeSubagents, setIncludeSubagents] = useState(false);

  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [previewArtifact, setPreviewArtifact] = useState<DeliverableArtifact | null>(null);
  const [exportMarkdown, setExportMarkdown] = useState<string | null>(null);
  const [toast, setToast] = useState('');

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(''), 2800);
  };

  const loadData = async (opts?: { forceRefresh?: boolean }) => {
    if (opts?.forceRefresh) setRefreshing(true);
    else setLoading(true);
    setError('');

    try {
      const data = await mcpBridge.fetchDashboardData({
        forceRefresh: Boolean(opts?.forceRefresh),
        includeArchived: true,
        includeSubagents,
      });
      setPayload(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    const unsub = mcpBridge.subscribe(() => {
      const st = mcpBridge.state;
      if (st.initialFilter) {
        if (st.initialFilter.projectId) setSelectedProjectId(st.initialFilter.projectId);
        if (st.initialFilter.search) setSearch(st.initialFilter.search);
        if (st.initialFilter.sessionId) setActiveSessionId(st.initialFilter.sessionId);
        if (st.initialFilter.view) setViewMode(st.initialFilter.view);
      }
      if (st.initialPayload) {
        setPayload(st.initialPayload);
        setLoading(false);
      }
    });

    mcpBridge.init().then(() => {
      loadData();
    });

    return unsub;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (mcpBridge.state.connected) {
      loadData();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [includeSubagents]);

  const filteredSessions = useMemo(() => {
    if (!payload) return [];
    const q = search.trim().toLowerCase();
    const now = Date.now();
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);

    return payload.sessions.filter((s) => {
      if (selectedProjectId !== 'all' && s.projectId !== selectedProjectId) return false;
      if (!includeArchived && s.archived) return false;
      if (onlyStarred && !s.starred) return false;
      if (onlyDeliverables && s.deliverableCount === 0) return false;
      if (onlyVersioned && s.commitCount === 0 && !s.versionTag.startsWith('v')) return false;
      if (category !== 'all' && s.category !== category) return false;

      if (timeRange !== 'all') {
        const ms = Date.parse(s.updatedAt);
        if (timeRange === 'today' && ms < todayStart.getTime()) return false;
        if (timeRange === '7d' && ms < now - 7 * 86400 * 1000) return false;
        if (timeRange === '30d' && ms < now - 30 * 86400 * 1000) return false;
      }

      if (q) {
        const hay = [
          s.title,
          s.summary,
          s.projectName,
          s.versionTag,
          s.goal,
          ...s.tags,
          ...s.whatWasDone,
          ...s.deliverablesPreview.map((d) => d.name),
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }

      return true;
    });
  }, [
    payload,
    selectedProjectId,
    includeArchived,
    onlyStarred,
    onlyDeliverables,
    onlyVersioned,
    category,
    timeRange,
    search,
  ]);

  const groupedByDate = useMemo(() => {
    const groups: { label: string; items: SessionCardView[] }[] = [];
    const map = new Map<string, SessionCardView[]>();
    for (const s of filteredSessions) {
      const key = formatDateGroup(s.updatedAt, lang);
      const list = map.get(key) || [];
      list.push(s);
      map.set(key, list);
    }
    for (const [label, items] of map.entries()) {
      groups.push({ label, items });
    }
    return groups;
  }, [filteredSessions, lang]);

  const visibleProjects: ProjectSummary[] = useMemo(() => {
    if (!payload) return [];
    if (selectedProjectId === 'all') return payload.projects;
    return payload.projects.filter((p) => p.projectId === selectedProjectId);
  }, [payload, selectedProjectId]);

  const handleSessionUpdated = (updated: SessionDigest) => {
    setPayload((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        sessions: prev.sessions.map((s) =>
          s.conversationId === updated.conversationId
            ? {
                ...s,
                title: updated.title,
                summary: updated.summary,
                whatWasDone: updated.whatWasDone,
                versionTag: updated.versionTag,
                tags: updated.tags,
                starred: updated.starred,
                pinned: updated.pinned,
                archived: updated.archived,
                digestSource: updated.digestSource,
                workStatus: updated.workStatus,
              }
            : s
        ),
      };
    });
  };

  const handleExport = async () => {
    const md = await mcpBridge.exportMarkdown(selectedProjectId === 'all' ? undefined : selectedProjectId);
    setExportMarkdown(md);
  };

  const renderSessionCard = (s: SessionCardView, timelineDot = false) => (
    <div
      key={s.conversationId}
      className={`sd-card ${activeSessionId === s.conversationId ? 'selected' : ''}`}
      onClick={() => setActiveSessionId(s.conversationId)}
    >
      {timelineDot && <span className="sd-timeline-dot" />}
      <div className="sd-card-top">
        <div className="sd-card-title-row">
          {s.pinned && <span title="已置顶">📌</span>}
          {s.starred && <span title="已星标" style={{ color: 'var(--warning)' }}>★</span>}
          <span className="sd-card-title">{s.title}</span>
          <span className="sd-badge sd-badge-iter">#{s.iterationNumber}</span>
          <span className="sd-badge sd-badge-ver">{s.versionTag}</span>
          {s.phaseCount > 1 && <span className="sd-badge sd-badge-auto">{s.phaseCount}阶段</span>}
          <span className={`sd-badge sd-badge-${s.digestSource}`}>
            {s.digestSource === 'ai' ? 'AI精炼' : s.digestSource === 'manual' ? '已编辑' : '自动'}
          </span>
        </div>
        <span style={{ fontSize: 11, color: 'var(--text-tertiary)', whiteSpace: 'nowrap' }}>
          {s.projectName}
        </span>
      </div>

      <div className="sd-card-time-row">
        <span>🕒 {formatTimeRange(s.startedAt, s.updatedAt)}</span>
        <span>⚡ 活跃 {formatDuration(s.activeDurationMs ?? s.durationMs, lang)}{s.spanDays > 1 ? ` · 跨${s.spanDays}天` : ''}</span>
        <span>💬 {s.turnCount} 轮 / {s.stepCount} 步</span>
        {(s.completionStats?.completed > 0 || s.completionStats?.iterated > 0) && (
          <span>✅ {s.completionStats.completed}完{s.completionStats.iterated ? ` · 🔧 ${s.completionStats.iterated}修` : ''}</span>
        )}
        {s.commitCount > 0 && <span>⎇ {s.commitCount} 提交</span>}
        <span style={{ marginLeft: 'auto' }}>{formatRelativeTime(s.updatedAt, lang)}</span>
      </div>

      <div className="sd-card-summary">{s.summary}</div>

      {s.phaseHighlights && s.phaseHighlights.length > 1 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 7 }}>
          {s.phaseHighlights.slice(0, 4).map((ph) => (
            <span key={ph.phaseIndex} className="sd-phase-chip">
              阶段{ph.phaseIndex}: {ph.title.slice(0, 14)}{ph.title.length > 14 ? '…' : ''}
            </span>
          ))}
          {s.phaseCount > 4 && (
            <span className="sd-phase-chip">+{s.phaseCount - 4} 阶段</span>
          )}
        </div>
      )}

      {s.deliverableCount > 0 && (
        <div className="sd-deliverable-pills" onClick={(e) => e.stopPropagation()}>
          <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
            📦 {s.deliverableCount} 产物
            {s.deliverableStats ? `（${[
              s.deliverableStats.docs ? `${s.deliverableStats.docs}文档` : '',
              s.deliverableStats.webAndImages ? `${s.deliverableStats.webAndImages}图/页` : '',
              s.deliverableStats.code ? `${s.deliverableStats.code}代码` : '',
            ].filter(Boolean).join('/')}）` : ''}:
          </span>
          {s.deliverablesPreview.map((d, idx) => (
            <button
              key={`${d.path}-${idx}`}
              className="sd-file-pill"
              onClick={() => setPreviewArtifact(d)}
              title={d.purpose ? `${d.path}\n${d.purpose}` : d.path}
            >
              <span className="sd-kind-tag">{KIND_ICON[d.kind] || 'FILE'}</span>
              {d.name}
            </button>
          ))}
          {s.deliverableCount > s.deliverablesPreview.length && (
            <button
              className="sd-file-pill"
              onClick={() => setActiveSessionId(s.conversationId)}
            >
              +{s.deliverableCount - s.deliverablesPreview.length} 更多
            </button>
          )}
        </div>
      )}
    </div>
  );

  return (
    <div className="sd-shell">
      {/* Header */}
      <header className="sd-header">
        <div className="sd-brand">
          <div className="sd-brand-icon">SD</div>
          <div style={{ minWidth: 0 }}>
            <div className="sd-brand-title">Session Digest · 项目会话摘要导航</div>
            <div className="sd-brand-sub">
              自动汇总每个项目的会话时间、完成事项、交付产物与版本迭代轨迹
            </div>
          </div>
        </div>

        <div className="sd-header-actions">
          {payload && (
            <div className="sd-kpi-strip">
              <span className="sd-kpi-pill">
                项目 <strong>{payload.stats.totalProjects}</strong>
              </span>
              <span className="sd-kpi-pill">
                会话 <strong>{payload.stats.totalSessions}</strong>
              </span>
              <span className="sd-kpi-pill">
                产物 <strong>{payload.stats.totalDeliverables}</strong>
              </span>
              <span className="sd-kpi-pill">
                近7天 <strong>{payload.stats.thisWeekSessions}</strong>
              </span>
            </div>
          )}
          <button
            className="sd-btn"
            onClick={() => loadData({ forceRefresh: true })}
            disabled={refreshing}
          >
            {refreshing ? '刷新中…' : '↻ 刷新索引'}
          </button>
          <button className="sd-btn" onClick={handleExport}>
            📄 导出报告
          </button>
          <button className="sd-btn sd-btn-icon" onClick={() => setLang((l) => (l === 'zh' ? 'en' : 'zh'))}>
            {lang === 'zh' ? 'EN' : '中'}
          </button>
        </div>
      </header>

      {/* Compact project bar for narrow aux_pane */}
      <div className="sd-compact-proj-bar">
        <select
          className="sd-select"
          style={{ flex: 1 }}
          value={selectedProjectId}
          onChange={(e) => setSelectedProjectId(e.target.value)}
        >
          <option value="all">全部项目 ({payload?.stats.totalSessions ?? 0})</option>
          {payload?.projects.map((p) => (
            <option key={p.projectId} value={p.projectId}>
              {p.projectName} · {p.currentVersion} ({p.sessionCount})
            </option>
          ))}
        </select>
      </div>

      <div className="sd-body">
        {/* Left Project Rail */}
        <aside className="sd-sidebar">
          <div className="sd-sidebar-section">
            <div className="sd-section-label">快捷筛选</div>
            <div className="sd-filter-checks">
              <button
                className={`sd-chip ${onlyStarred ? 'active' : ''}`}
                onClick={() => setOnlyStarred((v) => !v)}
              >
                ★ 星标
              </button>
              <button
                className={`sd-chip ${onlyDeliverables ? 'active' : ''}`}
                onClick={() => setOnlyDeliverables((v) => !v)}
              >
                📦 有产物
              </button>
              <button
                className={`sd-chip ${onlyVersioned ? 'active' : ''}`}
                onClick={() => setOnlyVersioned((v) => !v)}
              >
                🏷 含版本
              </button>
              <button
                className={`sd-chip ${includeArchived ? 'active' : ''}`}
                onClick={() => setIncludeArchived((v) => !v)}
              >
                含归档
              </button>
              <button
                className={`sd-chip ${includeSubagents ? 'active' : ''}`}
                onClick={() => setIncludeSubagents((v) => !v)}
              >
                含子代理
              </button>
            </div>
          </div>

          <div className="sd-project-list">
            <div className="sd-section-label" style={{ padding: '4px 6px 2px' }}>
              项目列表 ({payload?.projects.length ?? 0})
            </div>

            <button
              className={`sd-project-item ${selectedProjectId === 'all' ? 'active' : ''}`}
              onClick={() => setSelectedProjectId('all')}
            >
              <div className="sd-project-row-top">
                <span className="sd-project-name">🗂 全部项目</span>
                <span className="sd-badge sd-badge-iter">{payload?.stats.totalSessions ?? 0} 会话</span>
              </div>
              <div className="sd-project-meta">
                <span>{payload?.stats.totalDeliverables ?? 0} 交付产物</span>
                <span>{payload?.stats.totalCommits ?? 0} Git 提交</span>
              </div>
            </button>

            {payload?.projects.map((p) => (
              <button
                key={p.projectId}
                className={`sd-project-item ${selectedProjectId === p.projectId ? 'active' : ''}`}
                onClick={() => setSelectedProjectId(p.projectId)}
                title={p.workspacePath || p.projectName}
              >
                <div className="sd-project-row-top">
                  <span className="sd-project-name">{p.projectName}</span>
                  <span className="sd-badge sd-badge-ver">{p.currentVersion}</span>
                </div>
                <div className="sd-project-meta">
                  <span>{p.sessionCount} 会话 · {p.deliverableCount} 产物</span>
                  <span>{formatRelativeTime(p.latestActivityAt, lang)}</span>
                </div>
              </button>
            ))}
          </div>
        </aside>

        {/* Main Navigation Stage */}
        <main className="sd-main">
          <div className="sd-toolbar">
            <input
              className="sd-input sd-search-box"
              placeholder="搜索会话标题、做了什么、交付产物文件名、版本号、标签…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />

            <select
              className="sd-select"
              value={timeRange}
              onChange={(e) => setTimeRange(e.target.value as TimeRange)}
            >
              <option value="all">全部时间</option>
              <option value="today">今天</option>
              <option value="7d">近 7 天</option>
              <option value="30d">近 30 天</option>
            </select>

            <select
              className="sd-select"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
            >
              {Object.entries(CATEGORY_LABELS).map(([k, labels]) => (
                <option key={k} value={k}>
                  {labels[lang]}
                </option>
              ))}
            </select>

            <div className="sd-view-tabs">
              <button
                className={`sd-view-tab ${viewMode === 'timeline' ? 'active' : ''}`}
                onClick={() => setViewMode('timeline')}
              >
                时间轴
              </button>
              <button
                className={`sd-view-tab ${viewMode === 'versions' ? 'active' : ''}`}
                onClick={() => setViewMode('versions')}
              >
                版本演进
              </button>
              <button
                className={`sd-view-tab ${viewMode === 'cards' ? 'active' : ''}`}
                onClick={() => setViewMode('cards')}
              >
                卡片视图
              </button>
            </div>
          </div>

          <div className="sd-content">
            {loading ? (
              <div style={{ color: 'var(--text-tertiary)', padding: 24 }}>
                正在扫描 Antigravity 会话数据库与产物目录…
              </div>
            ) : error ? (
              <div style={{ color: 'var(--danger)', padding: 24 }}>加载失败：{error}</div>
            ) : viewMode === 'versions' ? (
              <div>
                {visibleProjects.map((proj) => (
                  <div key={proj.projectId} className="sd-version-project">
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                      <div>
                        <strong style={{ fontSize: 14 }}>{proj.projectName}</strong>{' '}
                        <span className="sd-badge sd-badge-ver">{proj.currentVersion}</span>{' '}
                        {proj.gitBranch && (
                          <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                            分支: <code>{proj.gitBranch}</code>
                          </span>
                        )}
                      </div>
                      <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                        {proj.sessionCount} 会话 · {proj.deliverableCount} 产物 · {proj.commitCount} 提交
                      </span>
                    </div>

                    {proj.versionTimeline.map((vg) => {
                      const groupSessions = filteredSessions.filter((s) =>
                        vg.sessionIds.includes(s.conversationId)
                      );
                      if (groupSessions.length === 0) return null;
                      return (
                        <div key={`${proj.projectId}-${vg.versionTag}`} className="sd-version-group">
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                            <span className="sd-badge sd-badge-ver">{vg.versionTag}</span>
                            <span className="sd-badge sd-badge-iter">{vg.iterationRange}</span>
                            <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                              {groupSessions.length} 会话 · {vg.deliverableCount} 产物 · {formatRelativeTime(vg.latestAt, lang)}
                            </span>
                          </div>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                            {groupSessions.map((s) => renderSessionCard(s, false))}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>
            ) : filteredSessions.length === 0 ? (
              <div style={{ color: 'var(--text-tertiary)', padding: 32, textAlign: 'center' }}>
                没有符合当前筛选条件的会话记录。
              </div>
            ) : viewMode === 'cards' ? (
              <div className="sd-grid">{filteredSessions.map((s) => renderSessionCard(s, false))}</div>
            ) : (
              <div>
                {groupedByDate.map((g) => (
                  <section key={g.label} className="sd-date-group">
                    <div className="sd-date-header">
                      <span>{g.label}</span>
                      <span style={{ fontSize: 11, fontWeight: 500, color: 'var(--text-tertiary)' }}>
                        ({g.items.length})
                      </span>
                      <div className="sd-date-line" />
                    </div>
                    <div className="sd-timeline-list">
                      {g.items.map((s) => renderSessionCard(s, true))}
                    </div>
                  </section>
                ))}
              </div>
            )}
          </div>
        </main>

        {/* Slide-over Detail Drawer */}
        {activeSessionId && (
          <SessionDrawer
            sessionId={activeSessionId}
            lang={lang}
            onClose={() => setActiveSessionId(null)}
            onUpdated={handleSessionUpdated}
            onPreviewArtifact={(art) => setPreviewArtifact(art)}
            onToast={showToast}
          />
        )}
      </div>

      {/* Deliverable Preview Modal */}
      {previewArtifact && (
        <ArtifactPreviewModal artifact={previewArtifact} onClose={() => setPreviewArtifact(null)} />
      )}

      {/* Markdown Export Modal */}
      {exportMarkdown !== null && (
        <div className="sd-modal-backdrop" onClick={() => setExportMarkdown(null)}>
          <div className="sd-modal" onClick={(e) => e.stopPropagation()}>
            <div className="sd-modal-header">
              <strong>导出 Markdown 项目迭代报告</strong>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  className="sd-btn sd-btn-primary"
                  onClick={async () => {
                    await navigator.clipboard?.writeText(exportMarkdown);
                    showToast('已复制 Markdown 报告到剪贴板');
                  }}
                >
                  复制全文
                </button>
                <button className="sd-btn sd-btn-icon" onClick={() => setExportMarkdown(null)}>
                  ✕
                </button>
              </div>
            </div>
            <div className="sd-modal-body">
              <pre className="sd-code-pre">{exportMarkdown}</pre>
            </div>
          </div>
        </div>
      )}

      {toast && <div className="sd-toast">{toast}</div>}
    </div>
  );
};
