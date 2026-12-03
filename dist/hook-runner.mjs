import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);

// src/core/store.ts
import fs4 from "node:fs";
import path4 from "node:path";
import os2 from "node:os";

// src/core/antigravity-reader.ts
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import readline from "node:readline";
import { DatabaseSync } from "node:sqlite";
var IDLE_CAP_MS = 10 * 60 * 1e3;
function getAppDataDir() {
  if (process.env.ANTIGRAVITY_APP_DATA_DIR) {
    return process.env.ANTIGRAVITY_APP_DATA_DIR;
  }
  return path.join(os.homedir(), ".gemini", "antigravity");
}
function decodeFileUri(uri) {
  if (!uri) return "";
  if (uri.startsWith("file://")) {
    try {
      const parsed = new URL(uri);
      return decodeURIComponent(parsed.pathname);
    } catch {
      return decodeURIComponent(uri.replace(/^file:\/\//, ""));
    }
  }
  return uri;
}
function deriveProjectName(workspacePath, projectId) {
  if (!workspacePath) {
    return projectId === "outside-of-project" || !projectId ? "\u672A\u5F52\u5C5E\u9879\u76EE" : projectId.slice(0, 8);
  }
  const base = path.basename(workspacePath);
  return base || workspacePath;
}
function normalizeIsoTimestamp(value) {
  if (!value) return "";
  const trimmed = value.trim();
  if (!trimmed) return "";
  const normalized = trimmed.includes(" ") && !trimmed.includes("T") ? trimmed.replace(" ", "T") : trimmed;
  const ms = Date.parse(normalized);
  if (Number.isNaN(ms)) return trimmed;
  return new Date(ms).toISOString();
}
function readConversationIndex(appDataDir = getAppDataDir()) {
  const dbPath = path.join(appDataDir, "conversation_summaries.db");
  const rows = [];
  if (fs.existsSync(dbPath)) {
    let db;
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
      const dbRows = stmt.all();
      for (const r of dbRows) {
        let uris = [];
        try {
          const rawUris = String(r.workspace_uris || "");
          if (rawUris.startsWith("[")) {
            const parsed = JSON.parse(rawUris);
            if (Array.isArray(parsed)) {
              uris = parsed.map((u) => String(u));
            }
          }
        } catch {
          uris = [];
        }
        const workspacePath = uris.length > 0 ? decodeFileUri(uris[0]) : "";
        const projectId = String(r.project_id || "") || "outside-of-project";
        rows.push({
          conversationId: String(r.conversation_id),
          title: String(r.title || ""),
          preview: String(r.preview || ""),
          stepCount: Number(r.step_count || 0),
          lastModifiedTime: normalizeIsoTimestamp(String(r.last_modified_time || "")),
          workspaceUris: uris,
          workspacePath,
          projectName: deriveProjectName(workspacePath, projectId),
          status: String(r.status || ""),
          source: String(r.source || ""),
          projectId,
          parentConversationId: String(r.parent_conversation_id || ""),
          nestingDepth: Number(r.nesting_depth || 0),
          lastUserInputTime: normalizeIsoTimestamp(String(r.last_user_input_time || "")),
          groupId: String(r.group_id || "")
        });
      }
    } catch {
    } finally {
      try {
        db?.close();
      } catch {
      }
    }
  }
  const seen = new Set(rows.map((r) => r.conversationId));
  const brainDir = path.join(appDataDir, "brain");
  if (fs.existsSync(brainDir)) {
    for (const entry of fs.readdirSync(brainDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      if (seen.has(entry.name)) continue;
      const transcriptPath = path.join(
        brainDir,
        entry.name,
        ".system_generated",
        "logs",
        "transcript.jsonl"
      );
      let mtimeIso = (/* @__PURE__ */ new Date()).toISOString();
      try {
        const st = fs.statSync(
          fs.existsSync(transcriptPath) ? transcriptPath : path.join(brainDir, entry.name)
        );
        mtimeIso = st.mtime.toISOString();
      } catch {
      }
      rows.push({
        conversationId: entry.name,
        title: "",
        preview: "",
        stepCount: 0,
        lastModifiedTime: mtimeIso,
        workspaceUris: [],
        workspacePath: "",
        projectName: "\u672A\u5F52\u5C5E\u9879\u76EE",
        status: "CASCADE_RUN_STATUS_IDLE",
        source: "brain_scan",
        projectId: "outside-of-project",
        parentConversationId: "",
        nestingDepth: 0,
        lastUserInputTime: "",
        groupId: ""
      });
    }
  }
  return rows;
}
function readAnnotationPbtxt(appDataDir, conversationId) {
  const annPath = path.join(appDataDir, "annotations", `${conversationId}.pbtxt`);
  if (!fs.existsSync(annPath)) {
    return { annotation: {}, mtimeMs: 0 };
  }
  try {
    const st = fs.statSync(annPath);
    const raw = fs.readFileSync(annPath, "utf8");
    const annotation = {};
    const titleMatch = raw.match(/\btitle\s*:\s*"((?:\\.|[^"\\])*)"/);
    if (titleMatch) {
      annotation.title = decodePbString(titleMatch[1]);
    }
    const archivedMatch = raw.match(/\barchived\s*:\s*(true|false)\b/);
    if (archivedMatch) {
      annotation.archived = archivedMatch[1] === "true";
    }
    const pinnedMatch = raw.match(/\bpinned\s*:\s*(true|false)\b/);
    if (pinnedMatch) {
      annotation.pinned = pinnedMatch[1] === "true";
    }
    const starredMatch = raw.match(/\bstarred\s*:\s*(true|false)\b/);
    if (starredMatch) {
      annotation.starred = starredMatch[1] === "true";
    }
    const tagsMatches = [...raw.matchAll(/\btags\s*:\s*"((?:\\.|[^"\\])*)"/g)];
    if (tagsMatches.length > 0) {
      annotation.tags = tagsMatches.map((m) => decodePbString(m[1]));
    }
    const viewSecMatch = raw.match(/last_user_view_time\s*:\s*\{\s*seconds\s*:\s*(\d+)/);
    if (viewSecMatch) {
      annotation.lastUserViewTime = new Date(Number(viewSecMatch[1]) * 1e3).toISOString();
    }
    return { annotation, mtimeMs: st.mtimeMs };
  } catch {
    return { annotation: {}, mtimeMs: 0 };
  }
}
function decodePbString(escaped) {
  try {
    return JSON.parse(`"${escaped.replace(/\n/g, "\\n")}"`);
  } catch {
    return escaped;
  }
}
function unwrapToolArg(value) {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"') || trimmed.startsWith("{") && trimmed.endsWith("}") || trimmed.startsWith("[") && trimmed.endsWith("]") || trimmed === "true" || trimmed === "false" || trimmed === "null") {
    try {
      return JSON.parse(trimmed);
    } catch {
      return value;
    }
  }
  return value;
}
function cleanUserPromptText(raw) {
  if (!raw) return "";
  let txt = raw.trim();
  const reqMatch = txt.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  if (reqMatch) {
    txt = reqMatch[1].trim();
  } else {
    txt = txt.replace(/<\/?USER_REQUEST>/gi, "").replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, "").replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/gi, "").trim();
  }
  return txt.replace(/\s+\n/g, "\n").trim();
}
function redactSensitiveText(text) {
  if (!text) return "";
  return text.replace(/\b(root|admin|mysql|postgres|user)\s*[:/]\s*[^\s,;，。]+/gi, "$1/[REDACTED]").replace(/(password|passwd|pwd|secret|token|api[_-]?key)\s*[:=]\s*[^\s,;，。]+/gi, "$1=[REDACTED]").replace(/(ssh\s+[^\s]+@[^\s]+)/gi, "ssh [HOST]").replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, (ip) => {
    if (ip.startsWith("127.") || ip.startsWith("0.")) return ip;
    const parts = ip.split(".");
    return `${parts[0]}.${parts[1]}.*.*`;
  });
}
function isEphemeralPath(filePath) {
  if (!filePath) return true;
  if (filePath.includes("/.system_generated/") || filePath.includes("/scratch/") || filePath.startsWith("/tmp/") || filePath.startsWith("/private/tmp/")) {
    return true;
  }
  return false;
}
function classifyArtifactKind(ext) {
  const lower = ext.toLowerCase();
  if ([".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg"].includes(lower)) return "image";
  if ([".md", ".mdx", ".txt", ".rst"].includes(lower)) return "markdown";
  if ([".pdf", ".docx", ".doc", ".pptx", ".xlsx", ".csv"].includes(lower)) return "document";
  if ([".html", ".htm"].includes(lower)) return "web";
  if ([
    ".ts",
    ".tsx",
    ".js",
    ".jsx",
    ".mjs",
    ".cjs",
    ".py",
    ".go",
    ".rs",
    ".java",
    ".json",
    ".yaml",
    ".yml",
    ".sql",
    ".sh",
    ".css",
    ".scss",
    ".toml",
    ".c",
    ".cpp",
    ".h"
  ].includes(lower)) {
    return "code";
  }
  return "other";
}
function extractFilePurpose(filePath, ext) {
  if (!filePath || !fs.existsSync(filePath)) return void 0;
  const lower = ext.toLowerCase();
  if (![
    ".md",
    ".mdx",
    ".html",
    ".htm",
    ".py",
    ".ts",
    ".tsx",
    ".js",
    ".jsx",
    ".mjs",
    ".sh",
    ".sql"
  ].includes(lower)) {
    return void 0;
  }
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile() || st.size === 0) return void 0;
    const maxRead = Math.min(st.size, 2048);
    const fd = fs.openSync(filePath, "r");
    const buf = Buffer.alloc(maxRead);
    fs.readSync(fd, buf, 0, maxRead, 0);
    fs.closeSync(fd);
    if (buf.includes(0)) return void 0;
    const head = buf.toString("utf8");
    if (lower === ".md" || lower === ".mdx") {
      for (const line of head.split("\n")) {
        const m = line.match(/^#{1,3}\s+(.+)/);
        if (m) {
          const clean = m[1].replace(/[*_`]/g, "").trim();
          if (clean.length >= 3) return clean.slice(0, 90);
        }
      }
      return void 0;
    }
    if (lower === ".html" || lower === ".htm") {
      const m = head.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      if (m && m[1].trim()) return m[1].trim().slice(0, 90);
      const h1 = head.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
      if (h1 && h1[1].trim()) return h1[1].replace(/<[^>]+>/g, "").trim().slice(0, 90);
      return void 0;
    }
    if (lower === ".py") {
      const docMatch = head.match(/(?:"""|''')([\s\S]*?)(?:"""|''')/);
      if (docMatch) {
        for (const l of docMatch[1].split("\n")) {
          const t = l.trim();
          if (!t || /^[=\-*#]+$/.test(t)) continue;
          return t.slice(0, 90);
        }
      }
      for (const l of head.split("\n")) {
        const t = l.trim();
        if (t.startsWith("#!") || t.startsWith("# -*-")) continue;
        if (t.startsWith("#")) {
          const c = t.replace(/^#+\s*/, "").trim();
          if (c.length >= 4 && !/^[=\-*]+$/.test(c)) return c.slice(0, 90);
        }
      }
      return void 0;
    }
    const blockMatch = head.match(/\/\*\*?([\s\S]*?)\*\//);
    if (blockMatch) {
      for (const l of blockMatch[1].split("\n")) {
        const c = l.replace(/^\s*\*?\s*/, "").trim();
        if (c.length >= 4 && !/^[=\-*]+$/.test(c)) return c.slice(0, 90);
      }
    }
    for (const l of head.split("\n")) {
      const t = l.trim();
      if (t.startsWith("#!") || t.startsWith("set ")) continue;
      if (t.startsWith("//") || t.startsWith("#") || t.startsWith("--")) {
        const c = t.replace(/^(?:\/\/|#|--)+\s*/, "").trim();
        if (c.length >= 4 && !/^[=\-*]+$/.test(c)) return c.slice(0, 90);
      }
    }
  } catch {
    return void 0;
  }
  return void 0;
}
async function parseTranscript(transcriptPath, workspacePath, brainDirPath) {
  const empty = {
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
    commandHighlights: []
  };
  if (!transcriptPath || !fs.existsSync(transcriptPath)) {
    return empty;
  }
  let startedAt;
  let endedAt;
  let prevEntryMs = 0;
  let activeDurationMs = 0;
  const activeDates = /* @__PURE__ */ new Set();
  const models = /* @__PURE__ */ new Set();
  let inputTokens = 0;
  let cacheReadTokens = 0;
  let outputTokens = 0;
  let stepCount = 0;
  const userRequests = [];
  const checkpoints = [];
  const plannerConclusions = [];
  const fileMap = /* @__PURE__ */ new Map();
  const fileTouches = [];
  const artifactSummaries = {};
  const commandHighlights = [];
  const turns = [];
  let currentTurn = null;
  const ensureTurn = (ts) => {
    if (!currentTurn) {
      currentTurn = {
        turnIndex: 1,
        startedAt: ts,
        endedAt: ts,
        userText: "",
        plannerReplies: [],
        checkpoints: [],
        fileTouches: [],
        latestSteps: [],
        commandHighlights: []
      };
    }
    return currentTurn;
  };
  const stream = fs.createReadStream(transcriptPath, { encoding: "utf8" });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.trim()) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    stepCount += 1;
    const type = String(entry.type || "");
    const stepIndex = Number(entry.step_index ?? stepCount - 1);
    const createdAt = normalizeIsoTimestamp(String(entry.created_at || ""));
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
          `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
        );
      }
      if (currentTurn && type !== "USER_INPUT") currentTurn.endedAt = createdAt;
    }
    if (type === "USER_INPUT") {
      const cleaned = cleanUserPromptText(String(entry.content || ""));
      if (currentTurn && (currentTurn.userText || currentTurn.plannerReplies.length > 0 || currentTurn.fileTouches.length > 0)) {
        turns.push(currentTurn);
      }
      currentTurn = {
        turnIndex: turns.length + 1,
        startedAt: createdAt || endedAt || "",
        endedAt: createdAt || endedAt || "",
        userText: cleaned,
        plannerReplies: [],
        checkpoints: [],
        fileTouches: [],
        latestSteps: [],
        commandHighlights: []
      };
      if (cleaned) {
        userRequests.push({ stepIndex, createdAt, text: cleaned });
      }
    } else if (type === "CHECKPOINT") {
      const content = String(entry.content || "").trim();
      if (content) {
        checkpoints.push({ createdAt, content });
        ensureTurn(createdAt).checkpoints.push({ createdAt, content });
      }
    } else if (type === "PLANNER_RESPONSE") {
      const turn = ensureTurn(createdAt);
      const model = String(entry.model || "").trim();
      if (model) models.add(model);
      inputTokens += Number(entry.input_tokens || 0);
      cacheReadTokens += Number(entry.cache_read_tokens || 0);
      outputTokens += Number(entry.output_tokens || 0);
      const content = String(entry.content || "").trim();
      if (content && content.length >= 20) {
        plannerConclusions.push({ createdAt, content });
        if (plannerConclusions.length > 30) {
          plannerConclusions.shift();
        }
        turn.plannerReplies.push({ createdAt, content });
      }
      const toolCalls = Array.isArray(entry.tool_calls) ? entry.tool_calls : [];
      for (const rawTc of toolCalls) {
        const tc = rawTc;
        const toolName = String(tc.name || "");
        const args = tc.args || {};
        if (toolName === "write_file" || toolName === "write_to_file" || toolName === "edit_file" || toolName === "replace_file_content" || toolName === "multi_replace_file_content") {
          const rawPath = unwrapToolArg(args.Path ?? args.TargetFile ?? args.path ?? args.target_file);
          if (typeof rawPath !== "string" || !rawPath) continue;
          const filePath = rawPath.trim();
          const rawArtMeta = unwrapToolArg(args.ArtifactMetadata);
          if (rawArtMeta && typeof rawArtMeta === "object" && "Summary" in rawArtMeta && typeof rawArtMeta.Summary === "string") {
            artifactSummaries[filePath] = String(rawArtMeta.Summary);
          }
          if (isEphemeralPath(filePath)) continue;
          const isBrain = Boolean(brainDirPath && filePath.startsWith(brainDirPath + path.sep));
          const isCreate = toolName === "write_file" || toolName === "write_to_file";
          const rel = isBrain ? filePath.slice(brainDirPath.length + 1) : workspacePath && filePath.startsWith(workspacePath + path.sep) ? filePath.slice(workspacePath.length + 1) : path.basename(filePath);
          const touchEvt = {
            path: filePath,
            relativePath: rel,
            name: path.basename(filePath),
            ext: path.extname(filePath),
            action: isCreate ? "created" : "modified",
            timestamp: createdAt || endedAt || "",
            turnIndex: turn.turnIndex,
            isBrain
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
                action: isCreate ? "created" : "modified",
                editCount: 1,
                firstTouchedAt: createdAt || endedAt || "",
                lastTouchedAt: createdAt || endedAt || ""
              });
            }
          }
        } else if (toolName === "update_steps") {
          const rawSteps = unwrapToolArg(args.steps);
          if (Array.isArray(rawSteps)) {
            turn.latestSteps = rawSteps.map((s) => {
              const obj = s;
              return {
                title: String(obj.title || "").trim(),
                status: String(obj.status || "").trim()
              };
            }).filter((s) => s.title);
          }
        } else if (toolName === "run_command") {
          const cmdRaw = unwrapToolArg(args.CommandLine ?? args.command);
          if (typeof cmdRaw === "string") {
            const cmd = cmdRaw.trim();
            if (/\b(git\s+(commit|tag|push)|npm\s+run\s+(build|deploy|release)|cargo\s+build|docker\s+build)\b/i.test(
              cmd
            )) {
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
    commandHighlights
  };
}
function scanBrainArtifacts(appDataDir, conversationId, artifactSummaries = {}) {
  const brainDir = path.join(appDataDir, "brain", conversationId);
  if (!fs.existsSync(brainDir)) {
    return { artifacts: [], latestMtimeMs: 0 };
  }
  const artifacts = [];
  let latestMtimeMs = 0;
  function walk(dir, relPrefix) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.name === "scratch") continue;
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
            source: "brain",
            action: "created"
          });
        } catch {
        }
      }
    }
  }
  walk(brainDir, "");
  artifacts.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
  return { artifacts, latestMtimeMs };
}

// src/core/digest-extractor.ts
import path3 from "node:path";
import fs3 from "node:fs";

// src/core/git-version-inspector.ts
import fs2 from "node:fs";
import path2 from "node:path";
import { execFileSync } from "node:child_process";
function readManifestVersion(workspacePath) {
  const pluginJson = path2.join(workspacePath, "plugin.json");
  if (fs2.existsSync(pluginJson)) {
    try {
      const parsed = JSON.parse(fs2.readFileSync(pluginJson, "utf8"));
      if (parsed.version) return { version: `v${parsed.version.replace(/^v/i, "")}`, source: "plugin.json" };
    } catch {
    }
  }
  const pkgJson = path2.join(workspacePath, "package.json");
  if (fs2.existsSync(pkgJson)) {
    try {
      const parsed = JSON.parse(fs2.readFileSync(pkgJson, "utf8"));
      if (parsed.version) return { version: `v${parsed.version.replace(/^v/i, "")}`, source: "package.json" };
    } catch {
    }
  }
  const pyproject = path2.join(workspacePath, "pyproject.toml");
  if (fs2.existsSync(pyproject)) {
    try {
      const txt = fs2.readFileSync(pyproject, "utf8");
      const m = txt.match(/^\s*version\s*=\s*["']([^"']+)["']/m);
      if (m) return { version: `v${m[1].replace(/^v/i, "")}`, source: "pyproject.toml" };
    } catch {
    }
  }
  const cargo = path2.join(workspacePath, "Cargo.toml");
  if (fs2.existsSync(cargo)) {
    try {
      const txt = fs2.readFileSync(cargo, "utf8");
      const m = txt.match(/^\s*version\s*=\s*["']([^"']+)["']/m);
      if (m) return { version: `v${m[1].replace(/^v/i, "")}`, source: "Cargo.toml" };
    } catch {
    }
  }
  const versionFile = path2.join(workspacePath, "VERSION");
  if (fs2.existsSync(versionFile)) {
    try {
      const v = fs2.readFileSync(versionFile, "utf8").trim().split(/\s+/)[0];
      if (v) return { version: v.startsWith("v") ? v : `v${v}`, source: "VERSION" };
    } catch {
    }
  }
  return {};
}
function runGit(cwd, args) {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      timeout: 2e3,
      stdio: ["ignore", "pipe", "ignore"]
    }).trim();
  } catch {
    return null;
  }
}
function inspectWorkspaceGit(workspacePath) {
  const empty = {
    workspacePath,
    isGitRepo: false,
    commits: [],
    tagMap: {}
  };
  if (!workspacePath || !fs2.existsSync(workspacePath)) {
    return empty;
  }
  const manifest = readManifestVersion(workspacePath);
  const gitCheck = runGit(workspacePath, ["rev-parse", "--is-inside-work-tree"]);
  if (gitCheck !== "true") {
    return {
      ...empty,
      manifestVersion: manifest.version,
      manifestSource: manifest.source
    };
  }
  const branch = runGit(workspacePath, ["rev-parse", "--abbrev-ref", "HEAD"]) || void 0;
  const tagMap = {};
  const tagOut = runGit(workspacePath, [
    "for-each-ref",
    "--sort=-creatordate",
    "--format=%(objectname)%09%(refname:short)",
    "refs/tags"
  ]);
  let latestTag;
  if (tagOut) {
    for (const line of tagOut.split("\n")) {
      const [objHash, tagName] = line.split("	");
      if (!tagName) continue;
      if (!latestTag) latestTag = tagName;
      const commitHash = runGit(workspacePath, ["rev-list", "-n", "1", tagName]) || objHash;
      if (!tagMap[commitHash]) tagMap[commitHash] = [];
      tagMap[commitHash].push(tagName);
    }
  }
  const commits = [];
  const logOut = runGit(workspacePath, [
    "log",
    "-n",
    "150",
    "--format=%H%x1f%h%x1f%aI%x1f%an%x1f%s"
  ]);
  if (logOut) {
    for (const line of logOut.split("\n")) {
      if (!line.trim()) continue;
      const [hash, shortHash, date, author, ...subjectParts] = line.split("");
      if (!hash) continue;
      const subject = subjectParts.join("").trim();
      commits.push({
        hash,
        shortHash,
        date,
        author,
        subject,
        tags: tagMap[hash] || []
      });
    }
  }
  return {
    workspacePath,
    isGitRepo: true,
    branch,
    manifestVersion: manifest.version,
    manifestSource: manifest.source,
    latestTag,
    commits,
    tagMap
  };
}
function matchCommitsToSession(repoInfo, startedAt, updatedAt) {
  if (!repoInfo.isGitRepo || repoInfo.commits.length === 0) return [];
  const startMs = Date.parse(startedAt || updatedAt);
  const endMs = Date.parse(updatedAt || startedAt);
  if (Number.isNaN(startMs) || Number.isNaN(endMs)) return [];
  const windowStart = startMs - 2 * 60 * 1e3;
  const windowEnd = endMs + 10 * 60 * 1e3;
  return repoInfo.commits.filter((c) => {
    const cMs = Date.parse(c.date);
    return !Number.isNaN(cMs) && cMs >= windowStart && cMs <= windowEnd;
  });
}
function extractVersionTokens(text) {
  if (!text) return [];
  const found = /* @__PURE__ */ new Set();
  const patterns = [
    /\bv\d+\.\d+(?:\.\d+)?(?:-[a-zA-Z0-9.]+)?\b/g,
    /\b\d+\.\d+\.\d+(?:-[a-zA-Z0-9.]+)?\b/g,
    /\b(?:Stage|Phase|Milestone)\s*\d+(?:\.\d+)?\b/gi,
    /迭代\s*#?\d+/g
  ];
  for (const re of patterns) {
    const matches = text.match(re);
    if (matches) {
      for (const m of matches) {
        const clean = m.trim();
        if (/^\d+\.\d+\.\d+$/.test(clean)) {
          const first = Number(clean.split(".")[0]);
          if (first > 30) continue;
          found.add(`v${clean}`);
        } else {
          found.add(clean);
        }
      }
    }
  }
  return Array.from(found).slice(0, 6);
}

// src/core/digest-extractor.ts
var PHASE_GAP_MS = 30 * 60 * 1e3;
var IDLE_CAP_MS2 = 10 * 60 * 1e3;
function stripMarkdownNoise(text) {
  return text.replace(/```[\s\S]*?```/g, " ").replace(/\[([^\]]+)\]\((?:file|conversation|https?):\/\/[^)]+\)/g, "$1").replace(/^#{1,6}\s+/gm, "").replace(/[*_`>]/g, "").replace(/\s+/g, " ").trim();
}
function cleanRequirementPrefix(text) {
  return redactSensitiveText(text).replace(/^\/(?:goal|plan|boost|grill-me|teamwork)\b\s*/i, "").replace(/\/Users\/[^\s]+/g, (p) => path3.basename(p)).replace(/\s+/g, " ").trim();
}
function truncateText(text, maxLen) {
  const clean = text.trim();
  if (clean.length <= maxLen) return clean;
  return clean.slice(0, maxLen - 1).trimEnd() + "\u2026";
}
function toLocalDateKey(iso) {
  const d = iso ? new Date(iso) : /* @__PURE__ */ new Date();
  if (Number.isNaN(d.getTime())) return "\u672A\u77E5\u65E5\u671F";
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function isTrivialPrompt(text) {
  const clean = cleanRequirementPrefix(text);
  if (!clean) return true;
  if (clean.length < 10 && /^(见图|看图|如图|好的|继续|可以|收到|确定|报错了|怎么报错了|ok)$/i.test(clean)) {
    return true;
  }
  return clean.length < 6;
}
function derivePhaseTitle(requirement, deliverables, phaseIdx) {
  const clean = cleanRequirementPrefix(requirement);
  if (clean && !isTrivialPrompt(clean)) {
    const firstClause = clean.split(/[。！？\n；]/)[0].trim();
    if (firstClause.length >= 6) {
      return truncateText(firstClause, 36);
    }
    return truncateText(clean, 36);
  }
  if (deliverables.length > 0) {
    return `\u9636\u6BB5 ${phaseIdx} \xB7 ${truncateText(deliverables[0].name, 26)}`;
  }
  return `\u5DE5\u4F5C\u9636\u6BB5 ${phaseIdx}`;
}
function pickPhaseOutcome(turns, deliverables, stepsProgress) {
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
    return `\u4EA7\u51FA ${deliverables.length} \u9879\u6587\u4EF6\uFF1A${deliverables.slice(0, 3).map((d) => d.name).join("\u3001")}`;
  }
  if (stepsProgress && stepsProgress.total > 0) {
    return `\u5B8C\u6210\u6B65\u9AA4\u6E05\u5355 ${stepsProgress.done}/${stepsProgress.total} \u9879\uFF1A${stepsProgress.items.slice(0, 3).join("\uFF1B")}`;
  }
  return `\u5B8C\u6210 ${turns.length} \u8F6E\u5BF9\u8BDD\u4EA4\u4E92\u4E0E\u6392\u67E5\u5206\u6790\u3002`;
}
function classifyPhaseStatus(requirement, outcome, deliverables, stepsProgress, isLastPhase, runState) {
  if (isLastPhase && runState === "CASCADE_RUN_STATUS_RUNNING") {
    return "in_progress";
  }
  if (stepsProgress && stepsProgress.total > 0 && stepsProgress.done < stepsProgress.total && isLastPhase) {
    return "in_progress";
  }
  const reqLower = requirement.toLowerCase();
  const outLower = outcome.toLowerCase();
  const isFixOrReview = /(报错|故障|问题|修复|排查|根因|对抗|审查|验收|漏洞|异常|热修|fix|bug|error)/.test(reqLower);
  if (isFixOrReview && /(修复|根因|已解决|正常|拦截|推翻|验证|排查|确认|已编写|已生成)/.test(outLower)) {
    return "iterated";
  }
  if (deliverables.length > 0 || stepsProgress && stepsProgress.total > 0 && stepsProgress.done === stepsProgress.total || /(已完成|已生成|已创建|已部署|已保存|全部|成功|正常|完成)/.test(outLower)) {
    return "completed";
  }
  return "follow_up";
}
function buildWorkPhases(stats, deliverableLookup, brainArtifacts, repoInfo, runState, override) {
  const turns = stats.turns;
  if (turns.length === 0) return [];
  const turnClusters = [];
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
    if (gap > PHASE_GAP_MS || isExplicitNewGoal && prevHasWork) {
      turnClusters.push([turn]);
    } else {
      prevCluster.push(turn);
    }
  }
  const phases = [];
  for (let i = 0; i < turnClusters.length; i++) {
    const cluster = turnClusters[i];
    const phaseIndex = i + 1;
    const startedAt = cluster[0].startedAt || stats.startedAt || "";
    const endedAt = cluster[cluster.length - 1].endedAt || startedAt;
    const dateKey = toLocalDateKey(startedAt);
    let phaseActiveMs = 0;
    let prevMs = 0;
    for (const t of cluster) {
      const sMs = Date.parse(t.startedAt);
      const eMs = Date.parse(t.endedAt);
      if (!Number.isNaN(sMs)) {
        if (prevMs > 0 && sMs - prevMs > 0 && sMs - prevMs <= IDLE_CAP_MS2) {
          phaseActiveMs += sMs - prevMs;
        }
        if (!Number.isNaN(eMs) && eMs > sMs) {
          phaseActiveMs += Math.min(eMs - sMs, IDLE_CAP_MS2 * 2);
          prevMs = eMs;
        } else {
          prevMs = sMs;
        }
      }
    }
    const rawRequests = cluster.map((t) => t.userText).filter(Boolean);
    const substantive = rawRequests.filter((r) => !isTrivialPrompt(r));
    const primaryReqRaw = substantive[0] || rawRequests[0] || "";
    const requirement = primaryReqRaw ? truncateText(cleanRequirementPrefix(primaryReqRaw), 220) : `\u9636\u6BB5 ${phaseIndex} \u4EA4\u4E92\u4EFB\u52A1`;
    const subRequirements = substantive.slice(1).map((r) => truncateText(cleanRequirementPrefix(r), 140)).filter((r, idx, arr) => r && r !== requirement && arr.indexOf(r) === idx).slice(0, 3);
    let latestSteps = [];
    for (const t of cluster) {
      if (t.latestSteps.length > 0) latestSteps = t.latestSteps;
    }
    const stepsProgress = latestSteps.length > 0 ? {
      done: latestSteps.filter((s) => s.status === "done").length,
      total: latestSteps.length,
      items: latestSteps.map((s) => s.title)
    } : void 0;
    const phaseDelivMap = /* @__PURE__ */ new Map();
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
            source: ft.isBrain ? "brain" : "workspace",
            action: ft.action
          });
        }
      }
    }
    const wStart = Date.parse(startedAt) - 6e4;
    const wEnd = Date.parse(endedAt) + 12e4;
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
      ...phaseCommits.map((c) => `${c.tags.join(" ")} ${c.subject}`)
    ].join(" ");
    const versionTokens = extractVersionTokens(versionCorpus);
    const phaseOverride = override?.phasesOverride?.find((p) => p.phaseIndex === phaseIndex);
    phases.push({
      phaseIndex,
      dateKey,
      startedAt,
      endedAt,
      activeDurationMs: Math.max(phaseActiveMs, 6e4),
      turnCount: cluster.length,
      title,
      requirement: phaseOverride?.requirement || requirement,
      subRequirements,
      completionStatus: phaseOverride?.completionStatus || completionStatus,
      outcome: phaseOverride?.outcome || outcome,
      stepsProgress,
      versionLabel: phaseOverride?.versionLabel || versionTokens[0],
      deliverables: phaseDeliverables,
      gitCommits: phaseCommits
    });
  }
  return phases;
}
function classifyCategory(text, deliverables) {
  const lower = text.toLowerCase();
  if (/(pcb|schematic|easyeda|立创|原理图|gerber|封装)/.test(lower)) return "hardware";
  if (/(fix|bug|error|报错|故障|排查|诊断|漏管|异常|崩溃|修复)/.test(lower)) return "bugfix";
  if (/(deploy|docker|install|安装|配置|环境|mcp|bridge|systemd|nginx|postgres|sql)/.test(lower))
    return "devops";
  if (/(design|architecture|架构|重构|plan|方案|插件|plugin|dashboard)/.test(lower))
    return "architecture";
  if (/(write|story|novel|小说|ppt|slides|报告|文档|docx|pdf|综述)/.test(lower) || deliverables.some((d) => d.kind === "document")) {
    return "content";
  }
  if (/(analy|research|调研|分析|源码|审计|评估)/.test(lower)) return "research";
  if (deliverables.some((d) => d.kind === "code" || d.kind === "web")) return "feature";
  return "general";
}
function deriveAutoTags(category, deliverables, gitCommits, detectedVersions) {
  const tags = /* @__PURE__ */ new Set();
  const categoryLabels = {
    feature: "\u529F\u80FD\u5F00\u53D1",
    bugfix: "\u6392\u969C\u4FEE\u590D",
    architecture: "\u67B6\u6784\u8BBE\u8BA1",
    research: "\u8C03\u7814\u5206\u6790",
    devops: "\u73AF\u5883\u90E8\u7F72",
    hardware: "\u786C\u4EF6EDA",
    content: "\u6587\u6863\u5185\u5BB9",
    general: "\u5E38\u89C4\u4F1A\u8BDD"
  };
  tags.add(categoryLabels[category]);
  if (deliverables.some((d) => d.kind === "image")) tags.add("\u542B\u56FE\u8868\u4EA7\u7269");
  if (deliverables.some((d) => d.kind === "code")) tags.add("\u4EE3\u7801\u53D8\u66F4");
  if (deliverables.some((d) => d.kind === "markdown" || d.kind === "document")) tags.add("\u6587\u6863\u4EA7\u7269");
  if (gitCommits.length > 0) tags.add("Git\u63D0\u4EA4");
  if (detectedVersions.length > 0) tags.add(detectedVersions[0]);
  return Array.from(tags).slice(0, 5);
}
function deriveTitle(row, annTitle, overrideTitle, firstRequest) {
  if (overrideTitle && overrideTitle.trim()) return overrideTitle.trim();
  if (annTitle && annTitle.trim()) return annTitle.trim();
  if (row.title && row.title.trim()) return row.title.trim();
  if (firstRequest) {
    const firstLine = cleanRequirementPrefix(firstRequest).split("\n")[0].trim();
    return truncateText(stripMarkdownNoise(firstLine), 54) || `\u4F1A\u8BDD ${row.conversationId.slice(0, 8)}`;
  }
  if (row.preview) return truncateText(stripMarkdownNoise(cleanRequirementPrefix(row.preview)), 54);
  return `\u4F1A\u8BDD ${row.conversationId.slice(0, 8)}`;
}
function computeDeliverableStats(deliverables) {
  let docs = 0;
  let webAndImages = 0;
  let code = 0;
  let other = 0;
  for (const d of deliverables) {
    if (d.kind === "markdown" || d.kind === "document") docs += 1;
    else if (d.kind === "web" || d.kind === "image") webAndImages += 1;
    else if (d.kind === "code") code += 1;
    else other += 1;
  }
  return { total: deliverables.length, docs, webAndImages, code, other };
}
function computeCompletionStats(phases) {
  let completed = 0;
  let iterated = 0;
  let inProgress = 0;
  let followUp = 0;
  for (const p of phases) {
    if (p.completionStatus === "completed") completed += 1;
    else if (p.completionStatus === "iterated") iterated += 1;
    else if (p.completionStatus === "in_progress") inProgress += 1;
    else followUp += 1;
  }
  return { completed, iterated, inProgress, followUp };
}
function computeIteratedDeliverables(phases, masterDeliverables) {
  const historyMap = /* @__PURE__ */ new Map();
  for (const ph of phases) {
    for (const d of ph.deliverables) {
      const entry = historyMap.get(d.path) || {
        name: d.name,
        relativePath: d.relativePath,
        path: d.path,
        history: []
      };
      if (!entry.history.some((h) => h.phaseIndex === ph.phaseIndex)) {
        entry.history.push({
          phaseIndex: ph.phaseIndex,
          timestamp: d.modifiedAt || ph.endedAt,
          action: entry.history.length === 0 && d.action === "created" ? "created" : "modified"
        });
      }
      historyMap.set(d.path, entry);
    }
  }
  const masterMap = new Map(masterDeliverables.map((d) => [d.path, d]));
  const result = [];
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
        history: item.history
      });
    }
  }
  result.sort((a, b) => b.versionCount - a.versionCount);
  return result;
}
function formatShortDuration(ms) {
  if (!ms || ms < 6e4) return "<1\u5206\u949F";
  const mins = Math.round(ms / 6e4);
  if (mins < 60) return `${mins}\u5206\u949F`;
  const h = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem ? `${h}\u5C0F\u65F6${rem}\u5206` : `${h}\u5C0F\u65F6`;
}
function synthesizeExecutiveSummary(row, stats, phases, deliverables, dStats, cStats, commits) {
  const firstReq = stats.userRequests[0]?.text || row.preview || "";
  const goal = truncateText(cleanRequirementPrefix(stripMarkdownNoise(firstReq)), 160);
  const lastConclusionRaw = stats.plannerConclusions[stats.plannerConclusions.length - 1]?.content || stats.checkpoints[stats.checkpoints.length - 1]?.content || "";
  const finalConclusion = truncateText(redactSensitiveText(stripMarkdownNoise(lastConclusionRaw)), 500);
  const versionProgression = [];
  for (const ph of phases) {
    const delivNote = ph.deliverables.length > 0 ? `\uFF08${ph.deliverables.length} \u4EA7\u7269\uFF09` : "";
    const verNote = ph.versionLabel ? `[${ph.versionLabel}] ` : "";
    versionProgression.push(`\u9636\u6BB5${ph.phaseIndex} \xB7 ${ph.dateKey.slice(5)} \xB7 ${verNote}${ph.title}${delivNote}`);
  }
  const whatWasDone = [];
  if (phases.length > 0) {
    for (const ph of phases.slice(0, 8)) {
      const statusLabel = ph.completionStatus === "completed" ? "\u5DF2\u5B8C\u6210" : ph.completionStatus === "iterated" ? "\u8FED\u4EE3\u4FEE\u590D" : ph.completionStatus === "in_progress" ? "\u8FDB\u884C\u4E2D" : "\u8DDF\u8FDB";
      whatWasDone.push(
        `[\u9636\u6BB5${ph.phaseIndex} \xB7 ${ph.dateKey.slice(5)}] ${ph.title}\uFF08${statusLabel}\uFF0C${ph.deliverables.length}\u4EA7\u7269\uFF09`
      );
    }
    if (phases.length > 8) {
      whatWasDone.push(`\u5176\u4F59 ${phases.length - 8} \u4E2A\u9636\u6BB5\u8BE6\u89C1\u201C\u65F6\u95F4\u7EBF\u4E0E\u9700\u6C42\u201D\u9762\u677F\u3002`);
    }
  } else if (goal) {
    whatWasDone.push(goal);
  }
  const delivParts = [];
  if (dStats.docs > 0) delivParts.push(`${dStats.docs} \u6587\u6863\u62A5\u544A`);
  if (dStats.webAndImages > 0) delivParts.push(`${dStats.webAndImages} \u9875\u9762/\u56FE\u8868`);
  if (dStats.code > 0) delivParts.push(`${dStats.code} \u811A\u672C\u4EE3\u7801`);
  if (dStats.other > 0) delivParts.push(`${dStats.other} \u5176\u4ED6`);
  const delivDesc = dStats.total > 0 ? `\u5171\u4EA4\u4ED8 ${dStats.total} \u9879\u4EA7\u7269\uFF08${delivParts.join(" / ")}\uFF09` : "\u6682\u65E0\u6587\u4EF6\u4EA7\u7269";
  let summary = "";
  if (phases.length >= 2) {
    const keyPhases = phases.filter((p, idx) => idx === 0 || idx === phases.length - 1 || p.deliverables.length > 0).slice(0, 5).map((p) => `\u2460\u2461\u2462\u2463\u2464`[0] ? `\u9636\u6BB5${p.phaseIndex}\xB7${truncateText(p.title, 18)}` : p.title);
    const doneDesc = `${cStats.completed} \u9879\u5B8C\u6210${cStats.iterated ? `\u3001${cStats.iterated} \u9879\u6392\u969C\u4FEE\u590D` : ""}`;
    summary = `\u8DE8\u8D8A ${stats.spanDays} \u5929\uFF08${phases.length} \u4E2A\u5DE5\u4F5C\u9636\u6BB5\u3001${stats.turnCount} \u8F6E\u5BF9\u8BDD\uFF0C\u7D2F\u8BA1\u6D3B\u8DC3 ${formatShortDuration(stats.activeDurationMs)}\uFF09\uFF0C${doneDesc}\uFF0C${delivDesc}\u3002\u4E3B\u7EBF\u6F14\u8FDB\uFF1A${keyPhases.join(" \u2192 ")}\u3002`;
  } else if (phases.length === 1) {
    const p = phases[0];
    summary = `${goal ? `\u9700\u6C42\uFF1A${truncateText(goal, 85)}\u3002` : ""}\u7ED3\u679C\uFF1A${truncateText(p.outcome, 120)}\uFF08${delivDesc}${commits.length ? `\uFF0C${commits.length} \u6B21 Git \u63D0\u4EA4` : ""}\uFF09\u3002`;
  } else if (finalConclusion && finalConclusion.length >= 25) {
    summary = truncateText(finalConclusion, 260);
  } else if (goal) {
    summary = goal;
  } else {
    summary = `\u5171\u6267\u884C ${row.stepCount || stats.stepCount} \u4E2A\u6B65\u9AA4\uFF0C\u6682\u65E0\u8BE6\u7EC6\u6587\u672C\u6458\u8981\u3002`;
  }
  return { goal, summary, whatWasDone, finalConclusion, versionProgression };
}
function buildMilestones(phases, deliverables, commits) {
  const items = [];
  for (const ph of phases) {
    items.push({
      timestamp: ph.startedAt,
      kind: "request",
      label: `\u9636\u6BB5${ph.phaseIndex} \u9700\u6C42`,
      detail: ph.requirement
    });
    items.push({
      timestamp: ph.endedAt,
      kind: "conclusion",
      label: `\u9636\u6BB5${ph.phaseIndex} \u5B8C\u6210`,
      detail: ph.outcome
    });
  }
  for (const del of deliverables.slice(0, 8)) {
    items.push({
      timestamp: del.modifiedAt,
      kind: "deliverable",
      label: del.source === "brain" ? "\u4EA4\u4ED8\u4EA7\u7269" : "\u5DE5\u4F5C\u533A\u6587\u4EF6",
      detail: `${del.relativePath}${del.purpose ? ` \u2014 ${del.purpose}` : ""}`
    });
  }
  for (const c of commits.slice(0, 5)) {
    items.push({
      timestamp: c.date,
      kind: "commit",
      label: `Git ${c.shortHash}`,
      detail: c.subject
    });
  }
  items.sort((a, b) => (a.timestamp || "").localeCompare(b.timestamp || ""));
  return items.slice(0, 30);
}
async function extractSessionDigest(row, appDataDir, repoInfo, override) {
  const brainDirPath = path3.join(appDataDir, "brain", row.conversationId);
  const transcriptPath = path3.join(brainDirPath, ".system_generated", "logs", "transcript.jsonl");
  let transcriptMtimeMs = 0;
  let transcriptSize = 0;
  if (fs3.existsSync(transcriptPath)) {
    try {
      const st = fs3.statSync(transcriptPath);
      transcriptMtimeMs = st.mtimeMs;
      transcriptSize = st.size;
    } catch {
    }
  }
  const { annotation, mtimeMs: annotationMtimeMs } = readAnnotationPbtxt(appDataDir, row.conversationId);
  const stats = await parseTranscript(transcriptPath, row.workspacePath, brainDirPath);
  const { artifacts: brainArtifacts, latestMtimeMs: brainMtimeMs } = scanBrainArtifacts(
    appDataDir,
    row.conversationId,
    stats.artifactSummaries
  );
  const deliverables = [...brainArtifacts];
  const deliverableLookup = /* @__PURE__ */ new Map();
  for (const ba of brainArtifacts) {
    deliverableLookup.set(ba.path, ba);
  }
  for (const wf of stats.workspaceFiles) {
    let sizeBytes = 0;
    try {
      if (fs3.existsSync(wf.path)) sizeBytes = fs3.statSync(wf.path).size;
    } catch {
    }
    const purpose = stats.artifactSummaries[wf.path] || extractFilePurpose(wf.path, wf.ext);
    const deliv = {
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
      source: "workspace",
      action: wf.action
    };
    deliverables.push(deliv);
    deliverableLookup.set(deliv.path, deliv);
  }
  deliverables.sort((a, b) => (b.modifiedAt || "").localeCompare(a.modifiedAt || ""));
  const startedAt = stats.startedAt || row.lastUserInputTime || row.lastModifiedTime || (/* @__PURE__ */ new Date()).toISOString();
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
  const title = deriveTitle(row, annotation.title, override?.title, stats.userRequests[0]?.text || "");
  const versionScanCorpus = [
    title,
    auto.summary,
    ...gitCommits.map((c) => `${c.tags.join(" ")} ${c.subject}`),
    ...deliverables.map((d) => d.name),
    ...stats.commandHighlights
  ].join(" ");
  const detectedVersions = extractVersionTokens(versionScanCorpus);
  const commitTags = gitCommits.flatMap((c) => c.tags);
  const defaultVersionTag = override?.versionTag || commitTags[0] || detectedVersions[0] || repoInfo?.manifestVersion || "";
  const category = classifyCategory(`${title} ${auto.goal} ${auto.summary}`, deliverables);
  const autoTags = deriveAutoTags(category, deliverables, gitCommits, detectedVersions);
  const mergedTags = override?.tags?.length ? override.tags : annotation.tags?.length ? annotation.tags : autoTags;
  const archived = override?.archived ?? annotation.archived ?? false;
  const starred = override?.starred ?? annotation.starred ?? false;
  const pinned = override?.pinned ?? annotation.pinned ?? false;
  const workStatus = override?.status ?? (archived ? "archived" : row.status === "CASCADE_RUN_STATUS_RUNNING" ? "in_progress" : "completed");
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
    notes: override?.notes || "",
    digestSource: override?.digestSource || "auto",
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
    versionProgression: override?.versionProgression?.length ? override.versionProgression : auto.versionProgression,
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
      annotationMtimeMs
    }
  };
}
function assignProjectIterationsAndSummaries(sessions, repoMap) {
  const byProject = /* @__PURE__ */ new Map();
  for (const s of sessions) {
    const list = byProject.get(s.projectId) || [];
    list.push(s);
    byProject.set(s.projectId, list);
  }
  const projects = [];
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
    const repo = primary.workspacePath ? repoMap.get(primary.workspacePath) : void 0;
    const verGroupsMap = /* @__PURE__ */ new Map();
    for (const s of asc) {
      const vt = s.versionTag || `Iter #${s.iterationNumber}`;
      const g = verGroupsMap.get(vt) || [];
      g.push(s);
      verGroupsMap.set(vt, g);
    }
    const versionTimeline = [];
    for (const [versionTag, groupSessions] of verGroupsMap.entries()) {
      const iters = groupSessions.map((g) => g.iterationNumber);
      const minIter = Math.min(...iters);
      const maxIter = Math.max(...iters);
      const iterationRange = minIter === maxIter ? `#${minIter}` : `#${minIter}\u2013#${maxIter}`;
      versionTimeline.push({
        versionTag,
        iterationRange,
        sessionCount: groupSessions.length,
        deliverableCount: groupSessions.reduce((acc, g) => acc + g.deliverables.length, 0),
        commitCount: groupSessions.reduce((acc, g) => acc + g.gitCommits.length, 0),
        earliestAt: groupSessions[0].startedAt,
        latestAt: groupSessions[groupSessions.length - 1].updatedAt,
        sessionIds: groupSessions.map((g) => g.conversationId),
        highlights: groupSessions.slice(0, 4).map((g) => g.title)
      });
    }
    versionTimeline.sort((a, b) => b.latestAt.localeCompare(a.latestAt));
    const latestSession = [...list].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
    const currentVersion = repo?.latestTag || repo?.manifestVersion || latestSession?.versionTag || `Iter #${Math.max(1, iter)}`;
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
      latestActivityAt: latestSession?.updatedAt || "",
      earliestActivityAt: asc[0]?.startedAt || "",
      versionTimeline
    });
  }
  projects.sort((a, b) => b.latestActivityAt.localeCompare(a.latestActivityAt));
  return projects;
}

// src/core/store.ts
var SCHEMA_VERSION = 2;
function getDataDir() {
  if (process.env.SESSION_DIGEST_DATA_DIR && process.env.SESSION_DIGEST_DATA_DIR.trim()) {
    return process.env.SESSION_DIGEST_DATA_DIR.trim();
  }
  return path4.join(os2.homedir(), ".gemini", "antigravity", "plugin_data", "session-digest");
}
function getStorePath(dataDir = getDataDir()) {
  return path4.join(dataDir, "session-digest-store.json");
}
function loadStore(dataDir = getDataDir()) {
  const storePath = getStorePath(dataDir);
  if (!fs4.existsSync(storePath)) {
    return {
      schemaVersion: SCHEMA_VERSION,
      lastIndexedAt: "",
      sessions: {},
      overrides: {}
    };
  }
  try {
    const raw = JSON.parse(fs4.readFileSync(storePath, "utf8"));
    return {
      schemaVersion: Number(raw.schemaVersion || 1),
      lastIndexedAt: String(raw.lastIndexedAt || ""),
      sessions: raw.sessions || {},
      overrides: raw.overrides || {}
    };
  } catch {
    return {
      schemaVersion: SCHEMA_VERSION,
      lastIndexedAt: "",
      sessions: {},
      overrides: {}
    };
  }
}
function saveStoreAtomic(store, dataDir = getDataDir()) {
  fs4.mkdirSync(dataDir, { recursive: true });
  const storePath = getStorePath(dataDir);
  const tmpPath = `${storePath}.tmp.${process.pid}`;
  fs4.writeFileSync(tmpPath, JSON.stringify(store, null, 2), "utf8");
  fs4.renameSync(tmpPath, storePath);
}
async function indexSingleConversation(conversationId, options) {
  if (!conversationId) return null;
  const appDataDir = options?.appDataDir || getAppDataDir();
  const dataDir = options?.dataDir || getDataDir();
  const store = loadStore(dataDir);
  const rows = readConversationIndex(appDataDir);
  const row = rows.find((r) => r.conversationId === conversationId);
  if (!row) return null;
  const repoInfo = row.workspacePath ? inspectWorkspaceGit(row.workspacePath) : void 0;
  const override = store.overrides[conversationId];
  const digest = await extractSessionDigest(row, appDataDir, repoInfo, override);
  store.schemaVersion = SCHEMA_VERSION;
  store.sessions[conversationId] = digest;
  store.lastIndexedAt = (/* @__PURE__ */ new Date()).toISOString();
  const repoMap = /* @__PURE__ */ new Map();
  if (row.workspacePath && repoInfo) repoMap.set(row.workspacePath, repoInfo);
  assignProjectIterationsAndSummaries(Object.values(store.sessions), repoMap);
  saveStoreAtomic(store, dataDir);
  return store.sessions[conversationId];
}

// src/hook/hook-runner.ts
async function main() {
  const raw = process.env.SESSION_DIGEST_HOOK_PAYLOAD || "";
  if (!raw.trim()) return;
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    return;
  }
  const conversationId = payload.conversationId;
  if (!conversationId) return;
  await indexSingleConversation(conversationId);
}
main().catch(() => {
  process.exit(0);
});
