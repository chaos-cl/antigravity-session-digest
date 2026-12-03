import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import readline from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import type {
  ArtifactKind,
  ConversationAnnotation,
  ConversationIndexRow,
  DeliverableArtifact,
  FileTouchEvent,
  StepChecklistItem,
  TranscriptStats,
  TurnRecord,
  UserRequestItem,
  WorkspaceFileChange,
} from './types.js';

const IDLE_CAP_MS = 10 * 60 * 1000;

export function getAppDataDir(): string {
  if (process.env.ANTIGRAVITY_APP_DATA_DIR) {
    return process.env.ANTIGRAVITY_APP_DATA_DIR;
  }
  return path.join(os.homedir(), '.gemini', 'antigravity');
}

export function decodeFileUri(uri: string): string {
  if (!uri) return '';
  if (uri.startsWith('file://')) {
    try {
      const parsed = new URL(uri);
      return decodeURIComponent(parsed.pathname);
    } catch {
      return decodeURIComponent(uri.replace(/^file:\/\//, ''));
    }
  }
  return uri;
}

export function deriveProjectName(workspacePath: string, projectId: string): string {
  if (!workspacePath) {
    return projectId === 'outside-of-project' || !projectId ? '未归属项目' : projectId.slice(0, 8);
  }
  const base = path.basename(workspacePath);
  return base || workspacePath;
}

export function normalizeIsoTimestamp(value: string | undefined | null): string {
  if (!value) return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  const normalized =
    trimmed.includes(' ') && !trimmed.includes('T') ? trimmed.replace(' ', 'T') : trimmed;
  const ms = Date.parse(normalized);
  if (Number.isNaN(ms)) return trimmed;
  return new Date(ms).toISOString();
}

export function readConversationIndex(appDataDir = getAppDataDir()): ConversationIndexRow[] {
  const dbPath = path.join(appDataDir, 'conversation_summaries.db');
  const rows: ConversationIndexRow[] = [];

  if (fs.existsSync(dbPath)) {
    let db: DatabaseSync | undefined;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true });
      const stmt = db.prepare(`
        SELECT
          conversation_id,
          title,
          preview,
          step_count,
          last_modified_time,
          workspace_uris,
          status,
          source,
          project_id,
          parent_conversation_id,
          nesting_depth,
          last_user_input_time,
          group_id
        FROM conversation_summaries
        ORDER BY last_modified_time DESC
      `);
      const dbRows = stmt.all() as Array<Record<string, unknown>>;
      for (const r of dbRows) {
        let uris: string[] = [];
        try {
          const rawUris = String(r.workspace_uris || '');
          if (rawUris.startsWith('[')) {
            const parsed = JSON.parse(rawUris);
            if (Array.isArray(parsed)) {
              uris = parsed.map((u) => String(u));
            }
          }
        } catch {
          uris = [];
        }
        const workspacePath = uris.length > 0 ? decodeFileUri(uris[0]) : '';
        const projectId = String(r.project_id || '') || 'outside-of-project';
        rows.push({
          conversationId: String(r.conversation_id),
          title: String(r.title || ''),
          preview: String(r.preview || ''),
          stepCount: Number(r.step_count || 0),
          lastModifiedTime: normalizeIsoTimestamp(String(r.last_modified_time || '')),
          workspaceUris: uris,
          workspacePath,
          projectName: deriveProjectName(workspacePath, projectId),
          status: String(r.status || ''),
          source: String(r.source || ''),
          projectId,
          parentConversationId: String(r.parent_conversation_id || ''),
          nestingDepth: Number(r.nesting_depth || 0),
          lastUserInputTime: normalizeIsoTimestamp(String(r.last_user_input_time || '')),
          groupId: String(r.group_id || ''),
        });
      }
    } catch {
      // Fallback below
    } finally {
      try {
        db?.close();
      } catch {
        // ignore
      }
    }
  }

  const seen = new Set(rows.map((r) => r.conversationId));
  const brainDir = path.join(appDataDir, 'brain');
  if (fs.existsSync(brainDir)) {
    for (const entry of fs.readdirSync(brainDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      if (seen.has(entry.name)) continue;
      const transcriptPath = path.join(
        brainDir,
        entry.name,
        '.system_generated',
        'logs',
        'transcript.jsonl'
      );
      let mtimeIso = new Date().toISOString();
      try {
        const st = fs.statSync(
          fs.existsSync(transcriptPath) ? transcriptPath : path.join(brainDir, entry.name)
        );
        mtimeIso = st.mtime.toISOString();
      } catch {
        // ignore
      }
      rows.push({
        conversationId: entry.name,
        title: '',
        preview: '',
        stepCount: 0,
        lastModifiedTime: mtimeIso,
        workspaceUris: [],
        workspacePath: '',
        projectName: '未归属项目',
        status: 'CASCADE_RUN_STATUS_IDLE',
        source: 'brain_scan',
        projectId: 'outside-of-project',
        parentConversationId: '',
        nestingDepth: 0,
        lastUserInputTime: '',
        groupId: '',
      });
    }
  }

  return rows;
}

export function readAnnotationPbtxt(
  appDataDir: string,
  conversationId: string
): { annotation: ConversationAnnotation; mtimeMs: number } {
  const annPath = path.join(appDataDir, 'annotations', `${conversationId}.pbtxt`);
  if (!fs.existsSync(annPath)) {
    return { annotation: {}, mtimeMs: 0 };
  }
  try {
    const st = fs.statSync(annPath);
    const raw = fs.readFileSync(annPath, 'utf8');
    const annotation: ConversationAnnotation = {};

    const titleMatch = raw.match(/\btitle\s*:\s*"((?:\\.|[^"\\])*)"/);
    if (titleMatch) {
      annotation.title = decodePbString(titleMatch[1]);
    }
    const archivedMatch = raw.match(/\barchived\s*:\s*(true|false)\b/);
    if (archivedMatch) {
      annotation.archived = archivedMatch[1] === 'true';
    }
    const pinnedMatch = raw.match(/\bpinned\s*:\s*(true|false)\b/);
    if (pinnedMatch) {
      annotation.pinned = pinnedMatch[1] === 'true';
    }
    const starredMatch = raw.match(/\bstarred\s*:\s*(true|false)\b/);
    if (starredMatch) {
      annotation.starred = starredMatch[1] === 'true';
    }
    const tagsMatches = [...raw.matchAll(/\btags\s*:\s*"((?:\\.|[^"\\])*)"/g)];
    if (tagsMatches.length > 0) {
      annotation.tags = tagsMatches.map((m) => decodePbString(m[1]));
    }
    const viewSecMatch = raw.match(/last_user_view_time\s*:\s*\{\s*seconds\s*:\s*(\d+)/);
    if (viewSecMatch) {
      annotation.lastUserViewTime = new Date(Number(viewSecMatch[1]) * 1000).toISOString();
    }

    return { annotation, mtimeMs: st.mtimeMs };
  } catch {
    return { annotation: {}, mtimeMs: 0 };
  }
}

function decodePbString(escaped: string): string {
  try {
    return JSON.parse(`"${escaped.replace(/\n/g, '\\n')}"`);
  } catch {
    return escaped;
  }
}

export function unwrapToolArg(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']')) ||
    trimmed === 'true' ||
    trimmed === 'false' ||
    trimmed === 'null'
  ) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return value;
    }
  }
  return value;
}

export function cleanUserPromptText(raw: string): string {
  if (!raw) return '';
  let txt = raw.trim();
  const reqMatch = txt.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  if (reqMatch) {
    txt = reqMatch[1].trim();
  } else {
    txt = txt
      .replace(/<\/?USER_REQUEST>/gi, '')
      .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, '')
      .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/gi, '')
      .trim();
  }
  return txt.replace(/\s+\n/g, '\n').trim();
}

export function redactSensitiveText(text: string): string {
  if (!text) return '';
  return text
    .replace(/\b(root|admin|mysql|postgres|user)\s*[:/]\s*[^\s,;，。]+/gi, '$1/[REDACTED]')
    .replace(/(password|passwd|pwd|secret|token|api[_-]?key)\s*[:=]\s*[^\s,;，。]+/gi, '$1=[REDACTED]')
    .replace(/(ssh\s+[^\s]+@[^\s]+)/gi, 'ssh [HOST]')
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, (ip) => {
      if (ip.startsWith('127.') || ip.startsWith('0.')) return ip;
      const parts = ip.split('.');
      return `${parts[0]}.${parts[1]}.*.*`;
    });
}

function isEphemeralPath(filePath: string): boolean {
  if (!filePath) return true;
  if (
    filePath.includes('/.system_generated/') ||
    filePath.includes('/scratch/') ||
    filePath.startsWith('/tmp/') ||
    filePath.startsWith('/private/tmp/')
  ) {
    return true;
  }
  return false;
}

export function classifyArtifactKind(ext: string): ArtifactKind {
  const lower = ext.toLowerCase();
  if (['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg'].includes(lower)) return 'image';
  if (['.md', '.mdx', '.txt', '.rst'].includes(lower)) return 'markdown';
  if (['.pdf', '.docx', '.doc', '.pptx', '.xlsx', '.csv'].includes(lower)) return 'document';
  if (['.html', '.htm'].includes(lower)) return 'web';
  if (
    [
      '.ts',
      '.tsx',
      '.js',
      '.jsx',
      '.mjs',
      '.cjs',
      '.py',
      '.go',
      '.rs',
      '.java',
      '.json',
      '.yaml',
      '.yml',
      '.sql',
      '.sh',
      '.css',
      '.scss',
      '.toml',
      '.c',
      '.cpp',
      '.h',
    ].includes(lower)
  ) {
    return 'code';
  }
  return 'other';
}

export function extractFilePurpose(filePath: string, ext: string): string | undefined {
  if (!filePath || !fs.existsSync(filePath)) return undefined;
  const lower = ext.toLowerCase();
  if (
    ![
      '.md',
      '.mdx',
      '.html',
      '.htm',
      '.py',
      '.ts',
      '.tsx',
      '.js',
      '.jsx',
      '.mjs',
      '.sh',
      '.sql',
    ].includes(lower)
  ) {
    return undefined;
  }

  try {
    const st = fs.statSync(filePath);
    if (!st.isFile() || st.size === 0) return undefined;
    const maxRead = Math.min(st.size, 2048);
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(maxRead);
    fs.readSync(fd, buf, 0, maxRead, 0);
    fs.closeSync(fd);
    if (buf.includes(0)) return undefined;

    const head = buf.toString('utf8');
    if (lower === '.md' || lower === '.mdx') {
      for (const line of head.split('\n')) {
        const m = line.match(/^#{1,3}\s+(.+)/);
        if (m) {
          const clean = m[1].replace(/[*_`]/g, '').trim();
          if (clean.length >= 3) return clean.slice(0, 90);
        }
      }
      return undefined;
    }

    if (lower === '.html' || lower === '.htm') {
      const m = head.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      if (m && m[1].trim()) return m[1].trim().slice(0, 90);
      const h1 = head.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
      if (h1 && h1[1].trim()) return h1[1].replace(/<[^>]+>/g, '').trim().slice(0, 90);
      return undefined;
    }

    if (lower === '.py') {
      const docMatch = head.match(/(?:"""|''')([\s\S]*?)(?:"""|''')/);
      if (docMatch) {
        for (const l of docMatch[1].split('\n')) {
          const t = l.trim();
          if (!t || /^[=\-*#]+$/.test(t)) continue;
          return t.slice(0, 90);
        }
      }
      for (const l of head.split('\n')) {
        const t = l.trim();
        if (t.startsWith('#!') || t.startsWith('# -*-')) continue;
        if (t.startsWith('#')) {
          const c = t.replace(/^#+\s*/, '').trim();
          if (c.length >= 4 && !/^[=\-*]+$/.test(c)) return c.slice(0, 90);
        }
      }
      return undefined;
    }

    // TS / JS / SH / SQL
    const blockMatch = head.match(/\/\*\*?([\s\S]*?)\*\//);
    if (blockMatch) {
      for (const l of blockMatch[1].split('\n')) {
        const c = l.replace(/^\s*\*?\s*/, '').trim();
        if (c.length >= 4 && !/^[=\-*]+$/.test(c)) return c.slice(0, 90);
      }
    }
    for (const l of head.split('\n')) {
      const t = l.trim();
      if (t.startsWith('#!') || t.startsWith('set ')) continue;
      if (t.startsWith('//') || t.startsWith('#') || t.startsWith('--')) {
        const c = t.replace(/^(?:\/\/|#|--)+\s*/, '').trim();
        if (c.length >= 4 && !/^[=\-*]+$/.test(c)) return c.slice(0, 90);
      }
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export async function parseTranscript(
  transcriptPath: string,
  workspacePath: string,
  brainDirPath: string
): Promise<TranscriptStats> {
  const empty: TranscriptStats = {
    durationMs: 0,
    activeDurationMs: 0,
    spanDays: 1,
    turnCount: 0,
    stepCount: 0,
    models: [],
    inputTokens: 0,
    cacheReadTokens: 0,
    outputTokens: 0,
    userRequests: [],
    turns: [],
    checkpoints: [],
    plannerConclusions: [],
    workspaceFiles: [],
    fileTouches: [],
    artifactSummaries: {},
    commandHighlights: [],
  };

  if (!transcriptPath || !fs.existsSync(transcriptPath)) {
    return empty;
  }

  let startedAt: string | undefined;
  let endedAt: string | undefined;
  let prevEntryMs = 0;
  let activeDurationMs = 0;
  const activeDates = new Set<string>();

  const models = new Set<string>();
  let inputTokens = 0;
  let cacheReadTokens = 0;
  let outputTokens = 0;
  let stepCount = 0;
  const userRequests: UserRequestItem[] = [];
  const checkpoints: { createdAt: string; content: string }[] = [];
  const plannerConclusions: { createdAt: string; content: string }[] = [];
  const fileMap = new Map<string, WorkspaceFileChange>();
  const fileTouches: FileTouchEvent[] = [];
  const artifactSummaries: Record<string, string> = {};
  const commandHighlights: string[] = [];

  const turns: TurnRecord[] = [];
  let currentTurn: TurnRecord | null = null;

  const ensureTurn = (ts: string): TurnRecord => {
    if (!currentTurn) {
      currentTurn = {
        turnIndex: 1,
        startedAt: ts,
        endedAt: ts,
        userText: '',
        plannerReplies: [],
        checkpoints: [],
        fileTouches: [],
        latestSteps: [],
        commandHighlights: [],
      };
    }
    return currentTurn;
  };

  const stream = fs.createReadStream(transcriptPath, { encoding: 'utf8' });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });

  for await (const line of rl) {
    if (!line.trim()) continue;
    let entry: Record<string, unknown>;
    try {
      entry = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }

    stepCount += 1;
    const type = String(entry.type || '');
    const stepIndex = Number(entry.step_index ?? stepCount - 1);
    const createdAt = normalizeIsoTimestamp(String(entry.created_at || ''));
    if (createdAt) {
      if (!startedAt) startedAt = createdAt;
      endedAt = createdAt;
      const ms = Date.parse(createdAt);
      if (!Number.isNaN(ms)) {
        if (prevEntryMs > 0) {
          const delta = ms - prevEntryMs;
          if (delta > 0 && delta <= IDLE_CAP_MS) {
            activeDurationMs += delta;
          }
        }
        prevEntryMs = ms;
        const d = new Date(ms);
        activeDates.add(
          `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
        );
      }
      if (currentTurn && type !== 'USER_INPUT') currentTurn.endedAt = createdAt;
    }

    if (type === 'USER_INPUT') {
      const cleaned = cleanUserPromptText(String(entry.content || ''));
      if (currentTurn && (currentTurn.userText || currentTurn.plannerReplies.length > 0 || currentTurn.fileTouches.length > 0)) {
        turns.push(currentTurn);
      }
      currentTurn = {
        turnIndex: turns.length + 1,
        startedAt: createdAt || endedAt || '',
        endedAt: createdAt || endedAt || '',
        userText: cleaned,
        plannerReplies: [],
        checkpoints: [],
        fileTouches: [],
        latestSteps: [],
        commandHighlights: [],
      };
      if (cleaned) {
        userRequests.push({ stepIndex, createdAt, text: cleaned });
      }
    } else if (type === 'CHECKPOINT') {
      const content = String(entry.content || '').trim();
      if (content) {
        checkpoints.push({ createdAt, content });
        ensureTurn(createdAt).checkpoints.push({ createdAt, content });
      }
    } else if (type === 'PLANNER_RESPONSE') {
      const turn = ensureTurn(createdAt);
      const model = String(entry.model || '').trim();
      if (model) models.add(model);
      inputTokens += Number(entry.input_tokens || 0);
      cacheReadTokens += Number(entry.cache_read_tokens || 0);
      outputTokens += Number(entry.output_tokens || 0);

      const content = String(entry.content || '').trim();
      if (content && content.length >= 20) {
        plannerConclusions.push({ createdAt, content });
        if (plannerConclusions.length > 30) {
          plannerConclusions.shift();
        }
        turn.plannerReplies.push({ createdAt, content });
      }

      const toolCalls = Array.isArray(entry.tool_calls) ? entry.tool_calls : [];
      for (const rawTc of toolCalls) {
        const tc = rawTc as Record<string, unknown>;
        const toolName = String(tc.name || '');
        const args = (tc.args || {}) as Record<string, unknown>;

        if (
          toolName === 'write_file' ||
          toolName === 'write_to_file' ||
          toolName === 'edit_file' ||
          toolName === 'replace_file_content' ||
          toolName === 'multi_replace_file_content'
        ) {
          const rawPath = unwrapToolArg(args.Path ?? args.TargetFile ?? args.path ?? args.target_file);
          if (typeof rawPath !== 'string' || !rawPath) continue;
          const filePath = rawPath.trim();

          const rawArtMeta = unwrapToolArg(args.ArtifactMetadata);
          if (
            rawArtMeta &&
            typeof rawArtMeta === 'object' &&
            'Summary' in rawArtMeta &&
            typeof (rawArtMeta as Record<string, unknown>).Summary === 'string'
          ) {
            artifactSummaries[filePath] = String((rawArtMeta as Record<string, unknown>).Summary);
          }

          if (isEphemeralPath(filePath)) continue;
          const isBrain = Boolean(brainDirPath && filePath.startsWith(brainDirPath + path.sep));
          const isCreate = toolName === 'write_file' || toolName === 'write_to_file';
          const rel = isBrain
            ? filePath.slice(brainDirPath.length + 1)
            : workspacePath && filePath.startsWith(workspacePath + path.sep)
              ? filePath.slice(workspacePath.length + 1)
              : path.basename(filePath);

          const touchEvt: FileTouchEvent = {
            path: filePath,
            relativePath: rel,
            name: path.basename(filePath),
            ext: path.extname(filePath),
            action: isCreate ? 'created' : 'modified',
            timestamp: createdAt || endedAt || '',
            turnIndex: turn.turnIndex,
            isBrain,
          };
          fileTouches.push(touchEvt);
          turn.fileTouches.push(touchEvt);

          if (!isBrain) {
            const existing = fileMap.get(filePath);
            if (existing) {
              existing.editCount += 1;
              if (createdAt) existing.lastTouchedAt = createdAt;
            } else {
              fileMap.set(filePath, {
                path: filePath,
                relativePath: rel,
                name: path.basename(filePath),
                ext: path.extname(filePath),
                action: isCreate ? 'created' : 'modified',
                editCount: 1,
                firstTouchedAt: createdAt || endedAt || '',
                lastTouchedAt: createdAt || endedAt || '',
              });
            }
          }
        } else if (toolName === 'update_steps') {
          const rawSteps = unwrapToolArg(args.steps);
          if (Array.isArray(rawSteps)) {
            turn.latestSteps = rawSteps
              .map((s) => {
                const obj = s as Record<string, unknown>;
                return {
                  title: String(obj.title || '').trim(),
                  status: String(obj.status || '').trim(),
                };
              })
              .filter((s) => s.title);
          }
        } else if (toolName === 'run_command') {
          const cmdRaw = unwrapToolArg(args.CommandLine ?? args.command);
          if (typeof cmdRaw === 'string') {
            const cmd = cmdRaw.trim();
            if (
              /\b(git\s+(commit|tag|push)|npm\s+run\s+(build|deploy|release)|cargo\s+build|docker\s+build)\b/i.test(
                cmd
              )
            ) {
              const snippet = cmd.slice(0, 140);
              if (commandHighlights.length < 15) commandHighlights.push(snippet);
              if (turn.commandHighlights.length < 5) turn.commandHighlights.push(snippet);
            }
          }
        }
      }
    }
  }

  if (currentTurn && (currentTurn.userText || currentTurn.plannerReplies.length > 0 || currentTurn.fileTouches.length > 0)) {
    turns.push(currentTurn);
  }

  const startMs = startedAt ? Date.parse(startedAt) : 0;
  const endMs = endedAt ? Date.parse(endedAt) : 0;
  const durationMs = startMs && endMs && endMs >= startMs ? endMs - startMs : 0;

  return {
    startedAt,
    endedAt,
    durationMs,
    activeDurationMs: activeDurationMs || Math.min(durationMs, IDLE_CAP_MS),
    spanDays: Math.max(1, activeDates.size),
    turnCount: userRequests.length || turns.length,
    stepCount,
    models: Array.from(models),
    inputTokens,
    cacheReadTokens,
    outputTokens,
    userRequests,
    turns,
    checkpoints,
    plannerConclusions,
    workspaceFiles: Array.from(fileMap.values()),
    fileTouches,
    artifactSummaries,
    commandHighlights,
  };
}

export function scanBrainArtifacts(
  appDataDir: string,
  conversationId: string,
  artifactSummaries: Record<string, string> = {}
): { artifacts: DeliverableArtifact[]; latestMtimeMs: number } {
  const brainDir = path.join(appDataDir, 'brain', conversationId);
  if (!fs.existsSync(brainDir)) {
    return { artifacts: [], latestMtimeMs: 0 };
  }

  const artifacts: DeliverableArtifact[] = [];
  let latestMtimeMs = 0;

  function walk(dir: string, relPrefix: string) {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'scratch') continue;
      const fullPath = path.join(dir, entry.name);
      const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(fullPath, relPath);
      } else if (entry.isFile()) {
        try {
          const st = fs.statSync(fullPath);
          if (st.mtimeMs > latestMtimeMs) latestMtimeMs = st.mtimeMs;
          const ext = path.extname(entry.name);
          const purpose = artifactSummaries[fullPath] || extractFilePurpose(fullPath, ext);
          artifacts.push({
            name: entry.name,
            path: fullPath,
            relativePath: relPath,
            ext,
            kind: classifyArtifactKind(ext),
            sizeBytes: st.size,
            modifiedAt: st.mtime.toISOString(),
            firstTouchedAt: st.birthtime ? st.birthtime.toISOString() : st.mtime.toISOString(),
            summary: artifactSummaries[fullPath],
            purpose,
            source: 'brain',
            action: 'created',
          });
        } catch {
          // ignore
        }
      }
    }
  }

  walk(brainDir, '');
  artifacts.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
  return { artifacts, latestMtimeMs };
}

export async function readTranscriptExcerpt(transcriptPath: string, maxChars = 6000): Promise<string> {
  if (!transcriptPath || !fs.existsSync(transcriptPath)) return '';
  const snippets: string[] = [];
  const stream = fs.createReadStream(transcriptPath, { encoding: 'utf8' });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });

  for await (const line of rl) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line) as Record<string, unknown>;
      const type = String(entry.type || '');
      const ts = String(entry.created_at || '');
      if (type === 'USER_INPUT') {
        const text = redactSensitiveText(cleanUserPromptText(String(entry.content || '')));
        if (text) snippets.push(`[USER ${ts}] ${text.slice(0, 600)}`);
      } else if (type === 'CHECKPOINT') {
        const text = String(entry.content || '').trim();
        if (text) snippets.push(`[CHECKPOINT ${ts}] ${text.slice(0, 600)}`);
      } else if (type === 'PLANNER_RESPONSE') {
        const text = String(entry.content || '').trim();
        if (text && text.length >= 40) {
          snippets.push(`[ASSISTANT ${ts}] ${text.slice(0, 900)}`);
        }
      }
    } catch {
      // ignore
    }
  }

  if (snippets.length === 0) return '';
  const joined = snippets.join('\n\n');
  if (joined.length <= maxChars) return joined;
  const head = joined.slice(0, Math.floor(maxChars * 0.4));
  const tail = joined.slice(-Math.floor(maxChars * 0.55));
  return `${head}\n\n... [中间省略 ${joined.length - head.length - tail.length} 字符] ...\n\n${tail}`;
}
