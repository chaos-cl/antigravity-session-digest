import path from 'node:path';
import fs from 'node:fs';
import {
  classifyArtifactKind,
  extractFilePurpose,
  parseTranscript,
  readAnnotationPbtxt,
  redactSensitiveText,
  scanBrainArtifacts,
} from './antigravity-reader.js';
import { extractVersionTokens, matchCommitsToSession } from './git-version-inspector.js';
import type {
  CompletionStats,
  ConversationIndexRow,
  DeliverableArtifact,
  DeliverableStats,
  GitCommitInfo,
  GitRepoInfo,
  IteratedDeliverable,
  PhaseCompletionStatus,
  ProjectSummary,
  SessionCategory,
  SessionDigest,
  SessionMilestone,
  SessionOverride,
  StepChecklistItem,
  TranscriptStats,
  TurnRecord,
  VersionMilestoneGroup,
  WorkPhase,
} from './types.js';

const PHASE_GAP_MS = 30 * 60 * 1000;
const IDLE_CAP_MS = 10 * 60 * 1000;

function stripMarkdownNoise(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[([^\]]+)\]\((?:file|conversation|https?):\/\/[^)]+\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[*_`>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanRequirementPrefix(text: string): string {
  return redactSensitiveText(text)
    .replace(/^\/(?:goal|plan|boost|grill-me|teamwork)\b\s*/i, '')
    .replace(/\/Users\/[^\s]+/g, (p) => path.basename(p))
    .replace(/\s+/g, ' ')
    .trim();
}

function truncateText(text: string, maxLen: number): string {
  const clean = text.trim();
  if (clean.length <= maxLen) return clean;
  return clean.slice(0, maxLen - 1).trimEnd() + '…';
}

function toLocalDateKey(iso: string): string {
  const d = iso ? new Date(iso) : new Date();
  if (Number.isNaN(d.getTime())) return '未知日期';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function isTrivialPrompt(text: string): boolean {
  const clean = cleanRequirementPrefix(text);
  if (!clean) return true;
  if (clean.length < 10 && /^(见图|看图|如图|好的|继续|可以|收到|确定|报错了|怎么报错了|ok)$/i.test(clean)) {
    return true;
  }
  return clean.length < 6;
}

function derivePhaseTitle(requirement: string, deliverables: DeliverableArtifact[], phaseIdx: number): string {
  const clean = cleanRequirementPrefix(requirement);
  if (clean && !isTrivialPrompt(clean)) {
    const firstClause = clean.split(/[。！？\n；]/)[0].trim();
    if (firstClause.length >= 6) {
      return truncateText(firstClause, 36);
    }
    return truncateText(clean, 36);
  }
  if (deliverables.length > 0) {
    return `阶段 ${phaseIdx} · ${truncateText(deliverables[0].name, 26)}`;
  }
  return `工作阶段 ${phaseIdx}`;
}

function pickPhaseOutcome(
  turns: TurnRecord[],
  deliverables: DeliverableArtifact[],
  stepsProgress?: { done: number; total: number; items: string[] }
): string {
  const allReplies = turns.flatMap((t) => t.plannerReplies);
  const allCheckpoints = turns.flatMap((t) => t.checkpoints);

  for (let i = allReplies.length - 1; i >= 0; i--) {
    const clean = redactSensitiveText(stripMarkdownNoise(allReplies[i].content));
    if (clean.length >= 25) {
      return truncateText(clean, 220);
    }
  }

  if (allCheckpoints.length > 0) {
    const cp = redactSensitiveText(stripMarkdownNoise(allCheckpoints[allCheckpoints.length - 1].content));
    if (cp.length >= 20) return truncateText(cp, 220);
  }

  if (deliverables.length > 0) {
    return `产出 ${deliverables.length} 项文件：${deliverables.slice(0, 3).map((d) => d.name).join('、')}`;
  }

  if (stepsProgress && stepsProgress.total > 0) {
    return `完成步骤清单 ${stepsProgress.done}/${stepsProgress.total} 项：${stepsProgress.items.slice(0, 3).join('；')}`;
  }

  return `完成 ${turns.length} 轮对话交互与排查分析。`;
}

function classifyPhaseStatus(
  requirement: string,
  outcome: string,
  deliverables: DeliverableArtifact[],
  stepsProgress: { done: number; total: number } | undefined,
  isLastPhase: boolean,
  runState: string
): PhaseCompletionStatus {
  if (isLastPhase && runState === 'CASCADE_RUN_STATUS_RUNNING') {
    return 'in_progress';
  }
  if (stepsProgress && stepsProgress.total > 0 && stepsProgress.done < stepsProgress.total && isLastPhase) {
    return 'in_progress';
  }
  const reqLower = requirement.toLowerCase();
  const outLower = outcome.toLowerCase();
  const isFixOrReview =
    /(报错|故障|问题|修复|排查|根因|对抗|审查|验收|漏洞|异常|热修|fix|bug|error)/.test(reqLower);
  if (
    isFixOrReview &&
    /(修复|根因|已解决|正常|拦截|推翻|验证|排查|确认|已编写|已生成)/.test(outLower)
  ) {
    return 'iterated';
  }
  if (
    deliverables.length > 0 ||
    (stepsProgress && stepsProgress.total > 0 && stepsProgress.done === stepsProgress.total) ||
    /(已完成|已生成|已创建|已部署|已保存|全部|成功|正常|完成)/.test(outLower)
  ) {
    return 'completed';
  }
  return 'follow_up';
}

function buildWorkPhases(
  stats: TranscriptStats,
  deliverableLookup: Map<string, DeliverableArtifact>,
  brainArtifacts: DeliverableArtifact[],
  repoInfo: GitRepoInfo | undefined,
  runState: string,
  override?: SessionOverride
): WorkPhase[] {
  const turns = stats.turns;
  if (turns.length === 0) return [];

  // Cluster turns into phases
  const turnClusters: TurnRecord[][] = [];
  for (const turn of turns) {
    const prevCluster = turnClusters[turnClusters.length - 1];
    if (!prevCluster) {
      turnClusters.push([turn]);
      continue;
    }
    const prevEndMs = Date.parse(prevCluster[prevCluster.length - 1].endedAt || prevCluster[prevCluster.length - 1].startedAt);
    const curStartMs = Date.parse(turn.startedAt || turn.endedAt);
    const gap = !Number.isNaN(prevEndMs) && !Number.isNaN(curStartMs) ? curStartMs - prevEndMs : 0;
    const isExplicitNewGoal = /^\/(?:goal|plan)\b/i.test(turn.userText.trim());
    const prevHasWork = prevCluster.some((t) => t.fileTouches.length > 0 || t.plannerReplies.length > 0);

    if (gap > PHASE_GAP_MS || (isExplicitNewGoal && prevHasWork)) {
      turnClusters.push([turn]);
    } else {
      prevCluster.push(turn);
    }
  }

  const phases: WorkPhase[] = [];

  for (let i = 0; i < turnClusters.length; i++) {
    const cluster = turnClusters[i];
    const phaseIndex = i + 1;
    const startedAt = cluster[0].startedAt || stats.startedAt || '';
    const endedAt = cluster[cluster.length - 1].endedAt || startedAt;
    const dateKey = toLocalDateKey(startedAt);

    // Active duration inside this cluster
    let phaseActiveMs = 0;
    let prevMs = 0;
    for (const t of cluster) {
      const sMs = Date.parse(t.startedAt);
      const eMs = Date.parse(t.endedAt);
      if (!Number.isNaN(sMs)) {
        if (prevMs > 0 && sMs - prevMs > 0 && sMs - prevMs <= IDLE_CAP_MS) {
          phaseActiveMs += sMs - prevMs;
        }
        if (!Number.isNaN(eMs) && eMs > sMs) {
          phaseActiveMs += Math.min(eMs - sMs, IDLE_CAP_MS * 2);
          prevMs = eMs;
        } else {
          prevMs = sMs;
        }
      }
    }

    // Extract substantive user requirements
    const rawRequests = cluster.map((t) => t.userText).filter(Boolean);
    const substantive = rawRequests.filter((r) => !isTrivialPrompt(r));
    const primaryReqRaw = substantive[0] || rawRequests[0] || '';
    const requirement = primaryReqRaw
      ? truncateText(cleanRequirementPrefix(primaryReqRaw), 220)
      : `阶段 ${phaseIndex} 交互任务`;

    const subRequirements = substantive
      .slice(1)
      .map((r) => truncateText(cleanRequirementPrefix(r), 140))
      .filter((r, idx, arr) => r && r !== requirement && arr.indexOf(r) === idx)
      .slice(0, 3);

    // Latest update_steps checklist in cluster
    let latestSteps: StepChecklistItem[] = [];
    for (const t of cluster) {
      if (t.latestSteps.length > 0) latestSteps = t.latestSteps;
    }
    const stepsProgress =
      latestSteps.length > 0
        ? {
            done: latestSteps.filter((s) => s.status === 'done').length,
            total: latestSteps.length,
            items: latestSteps.map((s) => s.title),
          }
        : undefined;

    // Phase deliverables (from fileTouches in this cluster + brainArtifacts created in window)
    const phaseDelivMap = new Map<string, DeliverableArtifact>();
    for (const t of cluster) {
      for (const ft of t.fileTouches) {
        const master = deliverableLookup.get(ft.path);
        const existing = phaseDelivMap.get(ft.path);
        if (existing) {
          existing.editCount = (existing.editCount || 1) + 1;
          existing.modifiedAt = ft.timestamp || existing.modifiedAt;
        } else {
          phaseDelivMap.set(ft.path, {
            name: ft.name,
            path: ft.path,
            relativePath: ft.relativePath,
            ext: ft.ext,
            kind: classifyArtifactKind(ft.ext),
            sizeBytes: master?.sizeBytes || 0,
            modifiedAt: ft.timestamp || endedAt,
            purpose: master?.purpose,
            summary: master?.summary,
            editCount: 1,
            phaseIndexes: [phaseIndex],
            source: ft.isBrain ? 'brain' : 'workspace',
            action: ft.action,
          });
        }
      }
    }

    // Also include brain artifacts whose mtime falls inside this phase window if not already touched via write_file
    const wStart = Date.parse(startedAt) - 60_000;
    const wEnd = Date.parse(endedAt) + 120_000;
    for (const ba of brainArtifacts) {
      const mMs = Date.parse(ba.modifiedAt);
      if (!Number.isNaN(mMs) && mMs >= wStart && mMs <= wEnd && !phaseDelivMap.has(ba.path)) {
        phaseDelivMap.set(ba.path, { ...ba, phaseIndexes: [phaseIndex] });
      }
    }

    const phaseDeliverables = Array.from(phaseDelivMap.values());
    const phaseCommits = repoInfo ? matchCommitsToSession(repoInfo, startedAt, endedAt) : [];

    const title = derivePhaseTitle(primaryReqRaw, phaseDeliverables, phaseIndex);
    const outcome = pickPhaseOutcome(cluster, phaseDeliverables, stepsProgress);
    const completionStatus = classifyPhaseStatus(
      requirement,
      outcome,
      phaseDeliverables,
      stepsProgress,
      i === turnClusters.length - 1,
      runState
    );

    const versionCorpus = [
      primaryReqRaw,
      outcome,
      ...phaseDeliverables.map((d) => d.name),
      ...phaseCommits.map((c) => `${c.tags.join(' ')} ${c.subject}`),
    ].join(' ');
    const versionTokens = extractVersionTokens(versionCorpus);
    const phaseOverride = override?.phasesOverride?.find((p) => p.phaseIndex === phaseIndex);

    phases.push({
      phaseIndex,
      dateKey,
      startedAt,
      endedAt,
      activeDurationMs: Math.max(phaseActiveMs, 60_000),
      turnCount: cluster.length,
      title,
      requirement: phaseOverride?.requirement || requirement,
      subRequirements,
      completionStatus: phaseOverride?.completionStatus || completionStatus,
      outcome: phaseOverride?.outcome || outcome,
      stepsProgress,
      versionLabel: phaseOverride?.versionLabel || versionTokens[0],
      deliverables: phaseDeliverables,
      gitCommits: phaseCommits,
    });
  }

  return phases;
}

function classifyCategory(text: string, deliverables: DeliverableArtifact[]): SessionCategory {
  const lower = text.toLowerCase();
  if (/(pcb|schematic|easyeda|立创|原理图|gerber|封装)/.test(lower)) return 'hardware';
  if (/(fix|bug|error|报错|故障|排查|诊断|漏管|异常|崩溃|修复)/.test(lower)) return 'bugfix';
  if (/(deploy|docker|install|安装|配置|环境|mcp|bridge|systemd|nginx|postgres|sql)/.test(lower))
    return 'devops';
  if (/(design|architecture|架构|重构|plan|方案|插件|plugin|dashboard)/.test(lower))
    return 'architecture';
  if (
    /(write|story|novel|小说|ppt|slides|报告|文档|docx|pdf|综述)/.test(lower) ||
    deliverables.some((d) => d.kind === 'document')
  ) {
    return 'content';
  }
  if (/(analy|research|调研|分析|源码|审计|评估)/.test(lower)) return 'research';
  if (deliverables.some((d) => d.kind === 'code' || d.kind === 'web')) return 'feature';
  return 'general';
}

function deriveAutoTags(
  category: SessionCategory,
  deliverables: DeliverableArtifact[],
  gitCommits: GitCommitInfo[],
  detectedVersions: string[]
): string[] {
  const tags = new Set<string>();
  const categoryLabels: Record<SessionCategory, string> = {
    feature: '功能开发',
    bugfix: '排障修复',
    architecture: '架构设计',
    research: '调研分析',
    devops: '环境部署',
    hardware: '硬件EDA',
    content: '文档内容',
    general: '常规会话',
  };
  tags.add(categoryLabels[category]);
  if (deliverables.some((d) => d.kind === 'image')) tags.add('含图表产物');
  if (deliverables.some((d) => d.kind === 'code')) tags.add('代码变更');
  if (deliverables.some((d) => d.kind === 'markdown' || d.kind === 'document')) tags.add('文档产物');
  if (gitCommits.length > 0) tags.add('Git提交');
  if (detectedVersions.length > 0) tags.add(detectedVersions[0]);
  return Array.from(tags).slice(0, 5);
}

function deriveTitle(
  row: ConversationIndexRow,
  annTitle: string | undefined,
  overrideTitle: string | undefined,
  firstRequest: string
): string {
  if (overrideTitle && overrideTitle.trim()) return overrideTitle.trim();
  if (annTitle && annTitle.trim()) return annTitle.trim();
  if (row.title && row.title.trim()) return row.title.trim();
  if (firstRequest) {
    const firstLine = cleanRequirementPrefix(firstRequest).split('\n')[0].trim();
    return truncateText(stripMarkdownNoise(firstLine), 54) || `会话 ${row.conversationId.slice(0, 8)}`;
  }
  if (row.preview) return truncateText(stripMarkdownNoise(cleanRequirementPrefix(row.preview)), 54);
  return `会话 ${row.conversationId.slice(0, 8)}`;
}

function computeDeliverableStats(deliverables: DeliverableArtifact[]): DeliverableStats {
  let docs = 0;
  let webAndImages = 0;
  let code = 0;
  let other = 0;
  for (const d of deliverables) {
    if (d.kind === 'markdown' || d.kind === 'document') docs += 1;
    else if (d.kind === 'web' || d.kind === 'image') webAndImages += 1;
    else if (d.kind === 'code') code += 1;
    else other += 1;
  }
  return { total: deliverables.length, docs, webAndImages, code, other };
}

function computeCompletionStats(phases: WorkPhase[]): CompletionStats {
  let completed = 0;
  let iterated = 0;
  let inProgress = 0;
  let followUp = 0;
  for (const p of phases) {
    if (p.completionStatus === 'completed') completed += 1;
    else if (p.completionStatus === 'iterated') iterated += 1;
    else if (p.completionStatus === 'in_progress') inProgress += 1;
    else followUp += 1;
  }
  return { completed, iterated, inProgress, followUp };
}

function computeIteratedDeliverables(
  phases: WorkPhase[],
  masterDeliverables: DeliverableArtifact[]
): IteratedDeliverable[] {
  const historyMap = new Map<
    string,
    {
      name: string;
      relativePath: string;
      path: string;
      history: { phaseIndex: number; timestamp: string; action: 'created' | 'modified' }[];
    }
  >();

  for (const ph of phases) {
    for (const d of ph.deliverables) {
      const entry = historyMap.get(d.path) || {
        name: d.name,
        relativePath: d.relativePath,
        path: d.path,
        history: [],
      };
      if (!entry.history.some((h) => h.phaseIndex === ph.phaseIndex)) {
        entry.history.push({
          phaseIndex: ph.phaseIndex,
          timestamp: d.modifiedAt || ph.endedAt,
          action: entry.history.length === 0 && d.action === 'created' ? 'created' : 'modified',
        });
      }
      historyMap.set(d.path, entry);
    }
  }

  const masterMap = new Map(masterDeliverables.map((d) => [d.path, d]));
  const result: IteratedDeliverable[] = [];
  for (const item of historyMap.values()) {
    const m = masterMap.get(item.path);
    if (m) {
      m.phaseIndexes = item.history.map((h) => h.phaseIndex);
    }
    if (item.history.length >= 2) {
      result.push({
        name: item.name,
        relativePath: item.relativePath,
        path: item.path,
        versionCount: item.history.length,
        history: item.history,
      });
    }
  }
  result.sort((a, b) => b.versionCount - a.versionCount);
  return result;
}

function formatShortDuration(ms: number): string {
  if (!ms || ms < 60_000) return '<1分钟';
  const mins = Math.round(ms / 60_000);
  if (mins < 60) return `${mins}分钟`;
  const h = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem ? `${h}小时${rem}分` : `${h}小时`;
}

function synthesizeExecutiveSummary(
  row: ConversationIndexRow,
  stats: TranscriptStats,
  phases: WorkPhase[],
  deliverables: DeliverableArtifact[],
  dStats: DeliverableStats,
  cStats: CompletionStats,
  commits: GitCommitInfo[]
): {
  goal: string;
  summary: string;
  whatWasDone: string[];
  finalConclusion: string;
  versionProgression: string[];
} {
  const firstReq = stats.userRequests[0]?.text || row.preview || '';
  const goal = truncateText(cleanRequirementPrefix(stripMarkdownNoise(firstReq)), 160);

  const lastConclusionRaw =
    stats.plannerConclusions[stats.plannerConclusions.length - 1]?.content ||
    stats.checkpoints[stats.checkpoints.length - 1]?.content ||
    '';
  const finalConclusion = truncateText(redactSensitiveText(stripMarkdownNoise(lastConclusionRaw)), 500);

  const versionProgression: string[] = [];
  for (const ph of phases) {
    const delivNote = ph.deliverables.length > 0 ? `（${ph.deliverables.length} 产物）` : '';
    const verNote = ph.versionLabel ? `[${ph.versionLabel}] ` : '';
    versionProgression.push(`阶段${ph.phaseIndex} · ${ph.dateKey.slice(5)} · ${verNote}${ph.title}${delivNote}`);
  }

  const whatWasDone: string[] = [];
  if (phases.length > 0) {
    for (const ph of phases.slice(0, 8)) {
      const statusLabel =
        ph.completionStatus === 'completed'
          ? '已完成'
          : ph.completionStatus === 'iterated'
            ? '迭代修复'
            : ph.completionStatus === 'in_progress'
              ? '进行中'
              : '跟进';
      whatWasDone.push(
        `[阶段${ph.phaseIndex} · ${ph.dateKey.slice(5)}] ${ph.title}（${statusLabel}，${ph.deliverables.length}产物）`
      );
    }
    if (phases.length > 8) {
      whatWasDone.push(`其余 ${phases.length - 8} 个阶段详见“时间线与需求”面板。`);
    }
  } else if (goal) {
    whatWasDone.push(goal);
  }

  const delivParts: string[] = [];
  if (dStats.docs > 0) delivParts.push(`${dStats.docs} 文档报告`);
  if (dStats.webAndImages > 0) delivParts.push(`${dStats.webAndImages} 页面/图表`);
  if (dStats.code > 0) delivParts.push(`${dStats.code} 脚本代码`);
  if (dStats.other > 0) delivParts.push(`${dStats.other} 其他`);
  const delivDesc = dStats.total > 0 ? `共交付 ${dStats.total} 项产物（${delivParts.join(' / ')}）` : '暂无文件产物';

  let summary = '';
  if (phases.length >= 2) {
    const keyPhases = phases
      .filter((p, idx) => idx === 0 || idx === phases.length - 1 || p.deliverables.length > 0)
      .slice(0, 5)
      .map((p) => `①②③④⑤`[0] ? `阶段${p.phaseIndex}·${truncateText(p.title, 18)}` : p.title);
    const doneDesc = `${cStats.completed} 项完成${cStats.iterated ? `、${cStats.iterated} 项排障修复` : ''}`;
    summary = `跨越 ${stats.spanDays} 天（${phases.length} 个工作阶段、${stats.turnCount} 轮对话，累计活跃 ${formatShortDuration(stats.activeDurationMs)}），${doneDesc}，${delivDesc}。主线演进：${keyPhases.join(' → ')}。`;
  } else if (phases.length === 1) {
    const p = phases[0];
    summary = `${goal ? `需求：${truncateText(goal, 85)}。` : ''}结果：${truncateText(p.outcome, 120)}（${delivDesc}${commits.length ? `，${commits.length} 次 Git 提交` : ''}）。`;
  } else if (finalConclusion && finalConclusion.length >= 25) {
    summary = truncateText(finalConclusion, 260);
  } else if (goal) {
    summary = goal;
  } else {
    summary = `共执行 ${row.stepCount || stats.stepCount} 个步骤，暂无详细文本摘要。`;
  }

  return { goal, summary, whatWasDone, finalConclusion, versionProgression };
}

function buildMilestones(
  phases: WorkPhase[],
  deliverables: DeliverableArtifact[],
  commits: GitCommitInfo[]
): SessionMilestone[] {
  const items: SessionMilestone[] = [];
  for (const ph of phases) {
    items.push({
      timestamp: ph.startedAt,
      kind: 'request',
      label: `阶段${ph.phaseIndex} 需求`,
      detail: ph.requirement,
    });
    items.push({
      timestamp: ph.endedAt,
      kind: 'conclusion',
      label: `阶段${ph.phaseIndex} 完成`,
      detail: ph.outcome,
    });
  }
  for (const del of deliverables.slice(0, 8)) {
    items.push({
      timestamp: del.modifiedAt,
      kind: 'deliverable',
      label: del.source === 'brain' ? '交付产物' : '工作区文件',
      detail: `${del.relativePath}${del.purpose ? ` — ${del.purpose}` : ''}`,
    });
  }
  for (const c of commits.slice(0, 5)) {
    items.push({
      timestamp: c.date,
      kind: 'commit',
      label: `Git ${c.shortHash}`,
      detail: c.subject,
    });
  }

  items.sort((a, b) => (a.timestamp || '').localeCompare(b.timestamp || ''));
  return items.slice(0, 30);
}

export async function extractSessionDigest(
  row: ConversationIndexRow,
  appDataDir: string,
  repoInfo: GitRepoInfo | undefined,
  override: SessionOverride | undefined
): Promise<SessionDigest> {
  const brainDirPath = path.join(appDataDir, 'brain', row.conversationId);
  const transcriptPath = path.join(brainDirPath, '.system_generated', 'logs', 'transcript.jsonl');

  let transcriptMtimeMs = 0;
  let transcriptSize = 0;
  if (fs.existsSync(transcriptPath)) {
    try {
      const st = fs.statSync(transcriptPath);
      transcriptMtimeMs = st.mtimeMs;
      transcriptSize = st.size;
    } catch {
      // ignore
    }
  }

  const { annotation, mtimeMs: annotationMtimeMs } = readAnnotationPbtxt(appDataDir, row.conversationId);
  const stats = await parseTranscript(transcriptPath, row.workspacePath, brainDirPath);
  const { artifacts: brainArtifacts, latestMtimeMs: brainMtimeMs } = scanBrainArtifacts(
    appDataDir,
    row.conversationId,
    stats.artifactSummaries
  );

  // Merge brain artifacts + workspace files into unified deliverables with purpose
  const deliverables: DeliverableArtifact[] = [...brainArtifacts];
  const deliverableLookup = new Map<string, DeliverableArtifact>();
  for (const ba of brainArtifacts) {
    deliverableLookup.set(ba.path, ba);
  }

  for (const wf of stats.workspaceFiles) {
    let sizeBytes = 0;
    try {
      if (fs.existsSync(wf.path)) sizeBytes = fs.statSync(wf.path).size;
    } catch {
      // ignore
    }
    const purpose = stats.artifactSummaries[wf.path] || extractFilePurpose(wf.path, wf.ext);
    const deliv: DeliverableArtifact = {
      name: wf.name,
      path: wf.path,
      relativePath: wf.relativePath,
      ext: wf.ext,
      kind: classifyArtifactKind(wf.ext),
      sizeBytes,
      modifiedAt: wf.lastTouchedAt,
      firstTouchedAt: wf.firstTouchedAt,
      purpose,
      editCount: wf.editCount,
      source: 'workspace',
      action: wf.action,
    };
    deliverables.push(deliv);
    deliverableLookup.set(deliv.path, deliv);
  }
  deliverables.sort((a, b) => (b.modifiedAt || '').localeCompare(a.modifiedAt || ''));

  const startedAt =
    stats.startedAt || row.lastUserInputTime || row.lastModifiedTime || new Date().toISOString();
  const updatedAt = stats.endedAt || row.lastModifiedTime || startedAt;

  const gitCommits = repoInfo ? matchCommitsToSession(repoInfo, startedAt, updatedAt) : [];
  const phases = buildWorkPhases(
    stats,
    deliverableLookup,
    brainArtifacts,
    repoInfo,
    row.status,
    override
  );
  const dStats = computeDeliverableStats(deliverables);
  const cStats = computeCompletionStats(phases);
  const iteratedDeliverables = computeIteratedDeliverables(phases, deliverables);

  const auto = synthesizeExecutiveSummary(
    row,
    stats,
    phases,
    deliverables,
    dStats,
    cStats,
    gitCommits
  );
  const title = deriveTitle(row, annotation.title, override?.title, stats.userRequests[0]?.text || '');

  const versionScanCorpus = [
    title,
    auto.summary,
    ...gitCommits.map((c) => `${c.tags.join(' ')} ${c.subject}`),
    ...deliverables.map((d) => d.name),
    ...stats.commandHighlights,
  ].join(' ');
  const detectedVersions = extractVersionTokens(versionScanCorpus);

  const commitTags = gitCommits.flatMap((c) => c.tags);
  const defaultVersionTag =
    override?.versionTag ||
    commitTags[0] ||
    detectedVersions[0] ||
    repoInfo?.manifestVersion ||
    '';

  const category = classifyCategory(`${title} ${auto.goal} ${auto.summary}`, deliverables);
  const autoTags = deriveAutoTags(category, deliverables, gitCommits, detectedVersions);
  const mergedTags = override?.tags?.length
    ? override.tags
    : annotation.tags?.length
      ? annotation.tags
      : autoTags;

  const archived = override?.archived ?? annotation.archived ?? false;
  const starred = override?.starred ?? annotation.starred ?? false;
  const pinned = override?.pinned ?? annotation.pinned ?? false;

  const workStatus =
    override?.status ??
    (archived
      ? 'archived'
      : row.status === 'CASCADE_RUN_STATUS_RUNNING'
        ? 'in_progress'
        : 'completed');

  return {
    conversationId: row.conversationId,
    projectId: row.projectId,
    projectName: row.projectName,
    workspacePath: row.workspacePath,
    parentConversationId: row.parentConversationId,
    isSubagent: Boolean(row.parentConversationId) || row.nestingDepth > 0,

    title,
    goal: auto.goal,
    summary: override?.summary?.trim() ? override.summary.trim() : auto.summary,
    whatWasDone: override?.whatWasDone?.length ? override.whatWasDone : auto.whatWasDone,
    finalConclusion: auto.finalConclusion,
    nextSteps: override?.nextSteps || [],
    notes: override?.notes || '',
    digestSource: override?.digestSource || 'auto',
    category,
    tags: mergedTags,

    startedAt,
    updatedAt,
    durationMs: stats.durationMs,
    activeDurationMs: stats.activeDurationMs,
    spanDays: stats.spanDays,
    turnCount: stats.turnCount,
    stepCount: Math.max(row.stepCount, stats.stepCount),
    runState: row.status,
    workStatus,

    starred,
    pinned,
    archived,

    iterationNumber: 1,
    versionTag: defaultVersionTag,
    detectedVersions,
    versionProgression: override?.versionProgression?.length
      ? override.versionProgression
      : auto.versionProgression,
    gitBranch: repoInfo?.branch,
    gitCommits,

    models: stats.models,
    inputTokens: stats.inputTokens,
    cacheReadTokens: stats.cacheReadTokens,
    outputTokens: stats.outputTokens,

    phaseCount: phases.length,
    phases,
    completionStats: cStats,
    deliverableStats: dStats,
    iteratedDeliverables,

    milestones: buildMilestones(phases, deliverables, gitCommits),
    deliverables,
    brainDirPath,
    transcriptPath,

    fingerprint: {
      transcriptMtimeMs,
      transcriptSize,
      brainMtimeMs,
      dbLastModifiedTime: row.lastModifiedTime,
      annotationMtimeMs,
    },
  };
}

export function assignProjectIterationsAndSummaries(
  sessions: SessionDigest[],
  repoMap: Map<string, GitRepoInfo>
): ProjectSummary[] {
  const byProject = new Map<string, SessionDigest[]>();
  for (const s of sessions) {
    const list = byProject.get(s.projectId) || [];
    list.push(s);
    byProject.set(s.projectId, list);
  }

  const projects: ProjectSummary[] = [];

  for (const [projectId, list] of byProject.entries()) {
    const asc = [...list].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
    let iter = 0;
    for (const s of asc) {
      if (!s.isSubagent) {
        iter += 1;
        s.iterationNumber = iter;
      } else {
        s.iterationNumber = iter > 0 ? iter : 1;
      }
      if (!s.versionTag) {
        s.versionTag = `Iter #${s.iterationNumber}`;
      }
    }

    const primary = asc.find((s) => s.workspacePath) || asc[0];
    const repo = primary.workspacePath ? repoMap.get(primary.workspacePath) : undefined;

    const verGroupsMap = new Map<string, SessionDigest[]>();
    for (const s of asc) {
      const vt = s.versionTag || `Iter #${s.iterationNumber}`;
      const g = verGroupsMap.get(vt) || [];
      g.push(s);
      verGroupsMap.set(vt, g);
    }

    const versionTimeline: VersionMilestoneGroup[] = [];
    for (const [versionTag, groupSessions] of verGroupsMap.entries()) {
      const iters = groupSessions.map((g) => g.iterationNumber);
      const minIter = Math.min(...iters);
      const maxIter = Math.max(...iters);
      const iterationRange = minIter === maxIter ? `#${minIter}` : `#${minIter}–#${maxIter}`;
      versionTimeline.push({
        versionTag,
        iterationRange,
        sessionCount: groupSessions.length,
        deliverableCount: groupSessions.reduce((acc, g) => acc + g.deliverables.length, 0),
        commitCount: groupSessions.reduce((acc, g) => acc + g.gitCommits.length, 0),
        earliestAt: groupSessions[0].startedAt,
        latestAt: groupSessions[groupSessions.length - 1].updatedAt,
        sessionIds: groupSessions.map((g) => g.conversationId),
        highlights: groupSessions.slice(0, 4).map((g) => g.title),
      });
    }
    versionTimeline.sort((a, b) => b.latestAt.localeCompare(a.latestAt));

    const latestSession = [...list].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
    const currentVersion =
      repo?.latestTag ||
      repo?.manifestVersion ||
      latestSession?.versionTag ||
      `Iter #${Math.max(1, iter)}`;

    projects.push({
      projectId,
      projectName: primary.projectName,
      workspacePath: primary.workspacePath,
      currentVersion,
      manifestVersion: repo?.manifestVersion,
      gitBranch: repo?.branch,
      latestTag: repo?.latestTag,
      sessionCount: list.filter((s) => !s.isSubagent).length,
      subagentCount: list.filter((s) => s.isSubagent).length,
      deliverableCount: list.reduce((acc, s) => acc + s.deliverables.length, 0),
      commitCount: list.reduce((acc, s) => acc + s.gitCommits.length, 0),
      totalTokens: list.reduce((acc, s) => acc + s.inputTokens + s.outputTokens, 0),
      latestActivityAt: latestSession?.updatedAt || '',
      earliestActivityAt: asc[0]?.startedAt || '',
      versionTimeline,
    });
  }

  projects.sort((a, b) => b.latestActivityAt.localeCompare(a.latestActivityAt));
  return projects;
}
