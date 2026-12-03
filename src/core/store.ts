import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { getAppDataDir, readConversationIndex } from './antigravity-reader.js';
import {
  assignProjectIterationsAndSummaries,
  extractSessionDigest,
} from './digest-extractor.js';
import { inspectWorkspaceGit } from './git-version-inspector.js';
import type {
  ConversationIndexRow,
  DashboardPayload,
  DigestStoreData,
  GitRepoInfo,
  ProjectSummary,
  SessionCardView,
  SessionDigest,
  SessionOverride,
} from './types.js';

const SCHEMA_VERSION = 2;

export function getDataDir(): string {
  if (process.env.SESSION_DIGEST_DATA_DIR && process.env.SESSION_DIGEST_DATA_DIR.trim()) {
    return process.env.SESSION_DIGEST_DATA_DIR.trim();
  }
  return path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'session-digest');
}

export function getStorePath(dataDir = getDataDir()): string {
  return path.join(dataDir, 'session-digest-store.json');
}

export function loadStore(dataDir = getDataDir()): DigestStoreData {
  const storePath = getStorePath(dataDir);
  if (!fs.existsSync(storePath)) {
    return {
      schemaVersion: SCHEMA_VERSION,
      lastIndexedAt: '',
      sessions: {},
      overrides: {},
    };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(storePath, 'utf8')) as Partial<DigestStoreData>;
    return {
      schemaVersion: Number(raw.schemaVersion || 1),
      lastIndexedAt: String(raw.lastIndexedAt || ''),
      sessions: (raw.sessions || {}) as Record<string, SessionDigest>,
      overrides: (raw.overrides || {}) as Record<string, SessionOverride>,
    };
  } catch {
    return {
      schemaVersion: SCHEMA_VERSION,
      lastIndexedAt: '',
      sessions: {},
      overrides: {},
    };
  }
}

export function saveStoreAtomic(store: DigestStoreData, dataDir = getDataDir()): void {
  fs.mkdirSync(dataDir, { recursive: true });
  const storePath = getStorePath(dataDir);
  const tmpPath = `${storePath}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, JSON.stringify(store, null, 2), 'utf8');
  fs.renameSync(tmpPath, storePath);
}

function getLatestBrainMtime(brainDirPath: string): number {
  if (!fs.existsSync(brainDirPath)) return 0;
  let latest = 0;
  try {
    for (const entry of fs.readdirSync(brainDirPath, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || entry.name === 'scratch') continue;
      const st = fs.statSync(path.join(brainDirPath, entry.name));
      if (st.mtimeMs > latest) latest = st.mtimeMs;
    }
  } catch {
    // ignore
  }
  return latest;
}

function isSessionStale(
  cached: SessionDigest | undefined,
  row: ConversationIndexRow,
  appDataDir: string
): boolean {
  if (!cached || !Array.isArray(cached.phases) || cached.activeDurationMs === undefined) return true;
  if (cached.fingerprint.dbLastModifiedTime !== row.lastModifiedTime) return true;

  const brainDirPath = path.join(appDataDir, 'brain', row.conversationId);
  const transcriptPath = path.join(brainDirPath, '.system_generated', 'logs', 'transcript.jsonl');
  if (fs.existsSync(transcriptPath)) {
    try {
      const st = fs.statSync(transcriptPath);
      if (
        st.mtimeMs !== cached.fingerprint.transcriptMtimeMs ||
        st.size !== cached.fingerprint.transcriptSize
      ) {
        return true;
      }
    } catch {
      return true;
    }
  } else if (cached.fingerprint.transcriptSize > 0) {
    return true;
  }

  const annPath = path.join(appDataDir, 'annotations', `${row.conversationId}.pbtxt`);
  if (fs.existsSync(annPath)) {
    try {
      if (fs.statSync(annPath).mtimeMs !== cached.fingerprint.annotationMtimeMs) return true;
    } catch {
      return true;
    }
  }

  const brainMtime = getLatestBrainMtime(brainDirPath);
  if (brainMtime !== cached.fingerprint.brainMtimeMs) return true;

  return false;
}

export async function indexAllConversations(options?: {
  forceRefresh?: boolean;
  appDataDir?: string;
  dataDir?: string;
}): Promise<{ store: DigestStoreData; projects: ProjectSummary[] }> {
  const appDataDir = options?.appDataDir || getAppDataDir();
  const dataDir = options?.dataDir || getDataDir();

  const store = loadStore(dataDir);
  const schemaOutdated = store.schemaVersion < SCHEMA_VERSION;
  const forceRefresh = Boolean(options?.forceRefresh) || schemaOutdated;
  const rows = readConversationIndex(appDataDir);

  const repoMap = new Map<string, GitRepoInfo>();
  for (const r of rows) {
    if (r.workspacePath && !repoMap.has(r.workspacePath)) {
      repoMap.set(r.workspacePath, inspectWorkspaceGit(r.workspacePath));
    }
  }

  const nextSessions: Record<string, SessionDigest> = {};
  let changed = schemaOutdated;

  for (const row of rows) {
    const cached = store.sessions[row.conversationId];
    const override = store.overrides[row.conversationId];
    const repoInfo = row.workspacePath ? repoMap.get(row.workspacePath) : undefined;

    if (!forceRefresh && !isSessionStale(cached, row, appDataDir)) {
      const updated = applyOverrideToDigest(cached, override, row.status);
      nextSessions[row.conversationId] = updated;
      continue;
    }

    const digest = await extractSessionDigest(row, appDataDir, repoInfo, override);
    nextSessions[row.conversationId] = digest;
    changed = true;
  }

  const digestList = Object.values(nextSessions);
  const projects = assignProjectIterationsAndSummaries(digestList, repoMap);

  store.schemaVersion = SCHEMA_VERSION;
  store.sessions = nextSessions;
  store.lastIndexedAt = new Date().toISOString();

  if (changed || !fs.existsSync(getStorePath(dataDir))) {
    saveStoreAtomic(store, dataDir);
  }

  return { store, projects };
}

export async function indexSingleConversation(
  conversationId: string,
  options?: { appDataDir?: string; dataDir?: string }
): Promise<SessionDigest | null> {
  if (!conversationId) return null;
  const appDataDir = options?.appDataDir || getAppDataDir();
  const dataDir = options?.dataDir || getDataDir();

  const store = loadStore(dataDir);
  const rows = readConversationIndex(appDataDir);
  const row = rows.find((r) => r.conversationId === conversationId);
  if (!row) return null;

  const repoInfo = row.workspacePath ? inspectWorkspaceGit(row.workspacePath) : undefined;
  const override = store.overrides[conversationId];
  const digest = await extractSessionDigest(row, appDataDir, repoInfo, override);

  store.schemaVersion = SCHEMA_VERSION;
  store.sessions[conversationId] = digest;
  store.lastIndexedAt = new Date().toISOString();

  const repoMap = new Map<string, GitRepoInfo>();
  if (row.workspacePath && repoInfo) repoMap.set(row.workspacePath, repoInfo);
  assignProjectIterationsAndSummaries(Object.values(store.sessions), repoMap);

  saveStoreAtomic(store, dataDir);
  return store.sessions[conversationId];
}

export function applyOverrideToDigest(
  digest: SessionDigest,
  override: SessionOverride | undefined,
  runState?: string
): SessionDigest {
  const next: SessionDigest = { ...digest };
  if (runState) next.runState = runState;
  if (!override) return next;

  if (override.title !== undefined && override.title.trim()) next.title = override.title.trim();
  if (override.summary !== undefined && override.summary.trim()) next.summary = override.summary.trim();
  if (override.whatWasDone !== undefined && override.whatWasDone.length > 0) {
    next.whatWasDone = override.whatWasDone;
  }
  if (override.versionTag !== undefined && override.versionTag.trim()) {
    next.versionTag = override.versionTag.trim();
  }
  if (override.versionProgression !== undefined && override.versionProgression.length > 0) {
    next.versionProgression = override.versionProgression;
  }
  if (override.phasesOverride?.length && Array.isArray(next.phases)) {
    next.phases = next.phases.map((p) => {
      const po = override.phasesOverride?.find((x) => x.phaseIndex === p.phaseIndex);
      if (!po) return p;
      return {
        ...p,
        requirement: po.requirement ?? p.requirement,
        outcome: po.outcome ?? p.outcome,
        completionStatus: po.completionStatus ?? p.completionStatus,
        versionLabel: po.versionLabel ?? p.versionLabel,
      };
    });
  }
  if (override.nextSteps !== undefined) next.nextSteps = override.nextSteps;
  if (override.notes !== undefined) next.notes = override.notes;
  if (override.tags !== undefined && override.tags.length > 0) next.tags = override.tags;
  if (override.starred !== undefined) next.starred = override.starred;
  if (override.pinned !== undefined) next.pinned = override.pinned;
  if (override.archived !== undefined) next.archived = override.archived;
  if (override.status !== undefined) next.workStatus = override.status;
  if (override.digestSource !== undefined) next.digestSource = override.digestSource;
  return next;
}

export async function updateSessionOverride(
  conversationId: string,
  patch: Partial<SessionOverride>,
  options?: { appDataDir?: string; dataDir?: string }
): Promise<SessionDigest | null> {
  const dataDir = options?.dataDir || getDataDir();
  const appDataDir = options?.appDataDir || getAppDataDir();
  const store = loadStore(dataDir);

  if (!store.sessions[conversationId]) {
    await indexAllConversations({ appDataDir, dataDir });
  }
  const freshStore = loadStore(dataDir);
  const existing = freshStore.sessions[conversationId];
  if (!existing) return null;

  const prevOverride = freshStore.overrides[conversationId] || { updatedAt: new Date().toISOString() };
  const mergedOverride: SessionOverride = {
    ...prevOverride,
    ...patch,
    updatedAt: new Date().toISOString(),
  };

  freshStore.overrides[conversationId] = mergedOverride;
  freshStore.sessions[conversationId] = applyOverrideToDigest(existing, mergedOverride);
  saveStoreAtomic(freshStore, dataDir);

  await syncToConversationService(conversationId, patch);

  return freshStore.sessions[conversationId];
}

export async function syncToConversationService(
  conversationId: string,
  patch: Partial<SessionOverride>
): Promise<void> {
  const lsAddr = process.env.ANTIGRAVITY_LS_ADDRESS;
  const csrf = process.env.ANTIGRAVITY_CSRF_TOKEN;
  if (!lsAddr || !csrf) return;

  const annotations: Record<string, unknown> = {};
  if (patch.title !== undefined) annotations.title = patch.title;
  if (patch.starred !== undefined) annotations.starred = patch.starred;
  if (patch.pinned !== undefined) annotations.pinned = patch.pinned;
  if (patch.archived !== undefined) annotations.archived = patch.archived;
  if (patch.tags !== undefined && patch.tags.length > 0) annotations.tags = patch.tags;

  if (Object.keys(annotations).length === 0) return;

  try {
    await fetch(`http://${lsAddr}/product.v1.ConversationService/UpdateConversation`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Connect-Protocol-Version': '1',
        'x-antigravity-csrf-token': csrf,
      },
      body: JSON.stringify({ conversationId, annotations }),
      signal: AbortSignal.timeout(1500),
    });
  } catch {
    // Non-fatal
  }
}

export function buildDashboardPayload(
  store: DigestStoreData,
  projects: ProjectSummary[],
  options?: { includeArchived?: boolean; includeSubagents?: boolean }
): DashboardPayload {
  const includeArchived = options?.includeArchived ?? true;
  const includeSubagents = options?.includeSubagents ?? false;

  const allSessions = Object.values(store.sessions);
  const filtered = allSessions
    .filter((s) => (includeArchived ? true : !s.archived))
    .filter((s) => (includeSubagents ? true : !s.isSubagent))
    .sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return b.updatedAt.localeCompare(a.updatedAt);
    });

  const sessions: SessionCardView[] = filtered.map((s) => ({
    conversationId: s.conversationId,
    projectId: s.projectId,
    projectName: s.projectName,
    workspacePath: s.workspacePath,
    parentConversationId: s.parentConversationId,
    isSubagent: s.isSubagent,
    title: s.title,
    goal: s.goal,
    summary: s.summary,
    whatWasDone: s.whatWasDone,
    digestSource: s.digestSource,
    category: s.category,
    tags: s.tags,
    startedAt: s.startedAt,
    updatedAt: s.updatedAt,
    durationMs: s.durationMs,
    activeDurationMs: s.activeDurationMs ?? s.durationMs,
    spanDays: s.spanDays ?? 1,
    turnCount: s.turnCount,
    stepCount: s.stepCount,
    runState: s.runState,
    workStatus: s.workStatus,
    starred: s.starred,
    pinned: s.pinned,
    archived: s.archived,
    iterationNumber: s.iterationNumber,
    versionTag: s.versionTag,
    versionProgression: s.versionProgression || [],
    gitBranch: s.gitBranch,
    commitCount: s.gitCommits.length,
    models: s.models,
    totalTokens: s.inputTokens + s.outputTokens,
    phaseCount: s.phaseCount ?? s.phases?.length ?? 0,
    phaseHighlights: (s.phases || []).slice(0, 6).map((p) => ({
      phaseIndex: p.phaseIndex,
      dateKey: p.dateKey,
      title: p.title,
      completionStatus: p.completionStatus,
      deliverableCount: p.deliverables.length,
    })),
    completionStats: s.completionStats || { completed: 0, iterated: 0, inProgress: 0, followUp: 0 },
    deliverableStats: s.deliverableStats || {
      total: s.deliverables.length,
      docs: 0,
      webAndImages: 0,
      code: 0,
      other: 0,
    },
    deliverableCount: s.deliverables.length,
    deliverablesPreview: s.deliverables.slice(0, 4),
  }));

  const weekAgoMs = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const mainSessions = allSessions.filter((s) => !s.isSubagent);

  return {
    generatedAt: new Date().toISOString(),
    projects,
    sessions,
    stats: {
      totalProjects: projects.length,
      totalSessions: mainSessions.length,
      totalSubagents: allSessions.length - mainSessions.length,
      totalDeliverables: mainSessions.reduce((acc, s) => acc + s.deliverables.length, 0),
      totalCommits: mainSessions.reduce((acc, s) => acc + s.gitCommits.length, 0),
      thisWeekSessions: mainSessions.filter((s) => Date.parse(s.updatedAt) >= weekAgoMs).length,
      aiRefinedCount: mainSessions.filter((s) => s.digestSource === 'ai').length,
    },
  };
}

function formatMsZh(ms: number): string {
  if (!ms || ms < 60_000) return '<1分钟';
  const mins = Math.round(ms / 60_000);
  if (mins < 60) return `${mins}分钟`;
  const h = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem ? `${h}小时${rem}分` : `${h}小时`;
}

export function generateProjectChangelogMarkdown(
  store: DigestStoreData,
  projects: ProjectSummary[],
  options?: { projectId?: string; conversationIds?: string[] }
): string {
  const targetProjects = options?.projectId
    ? projects.filter((p) => p.projectId === options.projectId)
    : projects;

  const idFilter = options?.conversationIds?.length ? new Set(options.conversationIds) : null;
  const lines: string[] = [
    '# Antigravity 项目会话摘要与版本迭代报告',
    '',
    `> 生成时间：${new Date().toLocaleString('zh-CN', { hour12: false })}`,
    '',
  ];

  for (const proj of targetProjects) {
    const projSessions = Object.values(store.sessions)
      .filter((s) => s.projectId === proj.projectId && !s.isSubagent)
      .filter((s) => (!idFilter ? true : idFilter.has(s.conversationId)))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

    if (projSessions.length === 0) continue;

    lines.push(`## 📦 ${proj.projectName}（当前版本：\`${proj.currentVersion}\`）`);
    if (proj.workspacePath) lines.push(`- **工作区路径**：\`${proj.workspacePath}\``);
    if (proj.gitBranch) lines.push(`- **Git 分支**：\`${proj.gitBranch}\``);
    lines.push(
      `- **统计**：${proj.sessionCount} 个会话 · ${proj.deliverableCount} 个产物 · ${proj.commitCount} 次提交`
    );
    lines.push('');

    for (const s of projSessions) {
      const startStr = s.startedAt ? new Date(s.startedAt).toLocaleString('zh-CN', { hour12: false }) : '未知';
      const endStr = s.updatedAt ? new Date(s.updatedAt).toLocaleString('zh-CN', { hour12: false }) : '';
      lines.push(`### [${s.title}](conversation://${s.conversationId}) · \`#${s.iterationNumber} ${s.versionTag}\``);
      lines.push(
        `- **时间线**：${startStr} ~ ${endStr}（跨 ${s.spanDays} 天，${s.phaseCount} 个阶段，累计活跃 ${formatMsZh(s.activeDurationMs)}）`
      );
      lines.push(`- **全局摘要**：${s.summary}`);

      if (s.phases && s.phases.length > 0) {
        lines.push('');
        lines.push('#### 需求与完成情况时间线');
        for (const ph of s.phases) {
          const stText =
            ph.completionStatus === 'completed'
              ? '✅已完成'
              : ph.completionStatus === 'iterated'
                ? '🔧迭代修复'
                : ph.completionStatus === 'in_progress'
                  ? '🔄进行中'
                  : '⏳待跟进';
          const tRange = `${new Date(ph.startedAt).toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' })}–${new Date(ph.endedAt).toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' })}`;
          lines.push(`- **阶段${ph.phaseIndex}（${ph.dateKey} ${tRange}）${stText}**`);
          lines.push(`  - 需求：${ph.requirement}`);
          lines.push(`  - 完成：${ph.outcome}`);
          if (ph.deliverables.length > 0) {
            const pLinks = ph.deliverables
              .slice(0, 8)
              .map((d) => `[${d.name}](file://${d.path})`)
              .join('、');
            lines.push(`  - 本阶段交付：${pLinks}`);
          }
        }
      }

      if (s.deliverables.length > 0) {
        lines.push('');
        lines.push(`#### 交付产物清单（共 ${s.deliverables.length} 项）`);
        for (const d of s.deliverables.slice(0, 20)) {
          lines.push(
            `- [${d.relativePath}](file://${d.path})${d.purpose ? ` — ${d.purpose}` : ''}`
          );
        }
      }

      if (s.iteratedDeliverables && s.iteratedDeliverables.length > 0) {
        lines.push('');
        lines.push('#### 版本与文件迭代演进');
        for (const it of s.iteratedDeliverables.slice(0, 10)) {
          const chain = it.history
            .map((h) => `阶段${h.phaseIndex}(${h.action === 'created' ? '新建' : '更新'})`)
            .join(' → ');
          lines.push(`- \`${it.name}\`（迭代 ${it.versionCount} 次）：${chain}`);
        }
      }

      if (s.gitCommits.length > 0) {
        const commits = s.gitCommits.slice(0, 5).map((c) => `\`${c.shortHash}\` ${c.subject}`).join('；');
        lines.push(`- **Git 提交**：${commits}`);
      }
      lines.push('');
    }
  }

  return lines.join('\n');
}
