import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  registerAppResource,
  registerAppTool,
  RESOURCE_MIME_TYPE,
} from '@modelcontextprotocol/ext-apps/server';
import { z } from 'zod';
import { getAppDataDir, readTranscriptExcerpt } from '../core/antigravity-reader.js';
import {
  buildDashboardPayload,
  generateProjectChangelogMarkdown,
  getDataDir,
  indexAllConversations,
  loadStore,
  updateSessionOverride,
} from '../core/store.js';

const APP_URI = 'ui://session-digest/app.html';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, '..');

function resolveHtmlPath(): string {
  if (process.env.SESSION_DIGEST_APP_HTML && fs.existsSync(process.env.SESSION_DIGEST_APP_HTML)) {
    return process.env.SESSION_DIGEST_APP_HTML;
  }
  const distPath = path.join(PLUGIN_ROOT, 'dist', 'app.html');
  if (fs.existsSync(distPath)) return distPath;
  const localPath = path.join(PLUGIN_ROOT, 'app.html');
  if (fs.existsSync(localPath)) return localPath;
  return distPath;
}

function isAllowedDeliverablePath(filePath: string, knownWorkspaces: Set<string>): boolean {
  const resolved = path.resolve(filePath);
  const appDataDir = path.resolve(getAppDataDir());
  const brainRoot = path.join(appDataDir, 'brain');
  if (resolved.startsWith(brainRoot + path.sep)) return true;

  for (const ws of knownWorkspaces) {
    if (!ws) continue;
    const resolvedWs = path.resolve(ws);
    if (resolved === resolvedWs || resolved.startsWith(resolvedWs + path.sep)) {
      return true;
    }
  }
  return false;
}

const IMAGE_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
};

export function createDigestServer() {
  const server = new McpServer(
    {
      name: 'session-digest',
      version: '1.0.0',
    },
    {
      capabilities: {
        tools: {},
        resources: {},
      },
    }
  );

  // 1. Register MCP App UI Resource
  registerAppResource(
    server,
    'Session Digest Dashboard',
    APP_URI,
    {
      description: 'Interactive visual dashboard for Antigravity project and session summaries, deliverables, and version iterations.',
      mimeType: RESOURCE_MIME_TYPE,
      _meta: {
        ui: {
          prefersBorder: false,
        },
      },
    },
    async () => {
      const htmlPath = resolveHtmlPath();
      const html = fs.existsSync(htmlPath)
        ? fs.readFileSync(htmlPath, 'utf8')
        : '<!doctype html><html><body><p>Session Digest UI bundle not built yet.</p></body></html>';
      return {
        contents: [
          {
            uri: APP_URI,
            mimeType: RESOURCE_MIME_TYPE,
            text: html,
            _meta: {
              ui: {
                prefersBorder: false,
              },
            },
          },
        ],
      };
    }
  );

  // 2. open_session_dashboard (Model + aux_pane + global sidebar entrypoint)
  registerAppTool(
    server,
    'open_session_dashboard',
    {
      title: 'Session Digest',
      description:
        'Open the interactive Session Digest visual dashboard to browse projects, session timestamps, what was done, delivered artifacts, and version iterations.',
      inputSchema: {
        projectId: z.string().optional().describe('Optional project ID to pre-select in the dashboard.'),
        search: z.string().optional().describe('Optional search query to pre-filter sessions.'),
        sessionId: z.string().optional().describe('Optional conversation ID to open immediately in the detail drawer.'),
        view: z.enum(['timeline', 'versions', 'cards']).optional().describe('Initial view mode.'),
      },
      _meta: {
        ui: {
          resourceUri: APP_URI,
          visibility: ['model', 'app'],
        },
        'com.google.antigravity/ui': {
          entrypoints: [
            { type: 'aux_pane', title: 'Session Digest' },
            { type: 'global', title: 'Session Digest' },
          ],
        },
      },
    },
    async (args) => {
      const { store, projects } = await indexAllConversations();
      const payload = buildDashboardPayload(store, projects, {
        includeArchived: true,
        includeSubagents: false,
      });

      const topProjects = projects
        .slice(0, 6)
        .map((p) => `- ${p.projectName} (${p.currentVersion}): ${p.sessionCount} 会话 / ${p.deliverableCount} 产物`)
        .join('\n');

      const text = [
        `已加载 Session Digest 仪表盘：共 ${payload.stats.totalProjects} 个项目、${payload.stats.totalSessions} 个主会话、${payload.stats.totalDeliverables} 项交付产物。`,
        topProjects ? `\n活跃项目概览：\n${topProjects}` : '',
      ]
        .filter(Boolean)
        .join('\n');

      // Keep structuredContent compact (<1 MiB); UI fetches full payload via app_get_dashboard_data if needed
      return {
        content: [{ type: 'text', text }],
        structuredContent: {
          initialFilter: {
            projectId: args.projectId || '',
            search: args.search || '',
            sessionId: args.sessionId || '',
            view: args.view || 'timeline',
          },
          stats: payload.stats,
          projects: payload.projects,
          sessions: payload.sessions.slice(0, 200),
          generatedAt: payload.generatedAt,
        },
      };
    }
  );

  // 3. list_project_digests (Model tool)
  server.registerTool(
    'list_project_digests',
    {
      title: 'List Project Digests',
      description:
        'List Antigravity projects and recent session digests with timestamps, summaries, deliverables, and version iterations.',
      inputSchema: {
        projectName: z.string().optional().describe('Filter by project name substring.'),
        search: z.string().optional().describe('Filter sessions by keyword in title, summary, or deliverables.'),
        days: z.number().int().positive().optional().describe('Only include sessions updated in the last N days.'),
        limit: z.number().int().min(1).max(100).optional().describe('Max sessions to return (default 20).'),
      },
    },
    async (args) => {
      const { store, projects } = await indexAllConversations();
      const limit = args.limit ?? 20;
      const cutoff = args.days ? Date.now() - args.days * 86400 * 1000 : 0;
      const projQ = args.projectName?.toLowerCase().trim();
      const searchQ = args.search?.toLowerCase().trim();

      const matchedProjects = projQ
        ? projects.filter((p) => p.projectName.toLowerCase().includes(projQ))
        : projects;
      const matchedProjIds = new Set(matchedProjects.map((p) => p.projectId));

      const sessions = Object.values(store.sessions)
        .filter((s) => !s.isSubagent)
        .filter((s) => (!projQ ? true : matchedProjIds.has(s.projectId)))
        .filter((s) => (!cutoff ? true : Date.parse(s.updatedAt) >= cutoff))
        .filter((s) => {
          if (!searchQ) return true;
          const hay = [
            s.title,
            s.summary,
            s.projectName,
            s.versionTag,
            ...s.deliverables.map((d) => d.name),
            ...s.tags,
          ]
            .join(' ')
            .toLowerCase();
          return hay.includes(searchQ);
        })
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, limit)
        .map((s) => ({
          conversationId: s.conversationId,
          projectName: s.projectName,
          title: s.title,
          startedAt: s.startedAt,
          updatedAt: s.updatedAt,
          iterationNumber: s.iterationNumber,
          versionTag: s.versionTag,
          digestSource: s.digestSource,
          summary: s.summary,
          deliverables: s.deliverables.slice(0, 8).map((d) => ({
            name: d.name,
            path: d.path,
            source: d.source,
            kind: d.kind,
          })),
          commitCount: s.gitCommits.length,
        }));

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                projects: matchedProjects.map((p) => ({
                  projectId: p.projectId,
                  projectName: p.projectName,
                  workspacePath: p.workspacePath,
                  currentVersion: p.currentVersion,
                  gitBranch: p.gitBranch,
                  sessionCount: p.sessionCount,
                  deliverableCount: p.deliverableCount,
                  latestActivityAt: p.latestActivityAt,
                })),
                sessions,
              },
              null,
              2
            ),
          },
        ],
      };
    }
  );

  // 4. get_session_digest (Model tool)
  server.registerTool(
    'get_session_digest',
    {
      title: 'Get Session Digest',
      description:
        'Get the detailed digest of a single conversation (time, what was done, deliverables, git commits, version) plus optional transcript excerpt for AI refinement.',
      inputSchema: {
        conversationId: z.string().describe('Conversation UUID.'),
        includeExcerpt: z.boolean().optional().describe('Include condensed transcript excerpt for AI summarization.'),
      },
    },
    async (args) => {
      const { store } = await indexAllConversations();
      const digest = store.sessions[args.conversationId];
      if (!digest) {
        return {
          isError: true,
          content: [{ type: 'text', text: `未找到会话 ${args.conversationId}` }],
        };
      }

      const excerpt = args.includeExcerpt
        ? await readTranscriptExcerpt(digest.transcriptPath, 6000)
        : undefined;

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ digest, transcriptExcerpt: excerpt }, null, 2),
          },
        ],
      };
    }
  );

  // 5. save_session_digest (Model tool — persists AI-refined summaries)
  server.registerTool(
    'save_session_digest',
    {
      title: 'Save Refined Session Digest',
      description:
        'Persist an AI-refined or structured digest for a conversation (title, summary, whatWasDone, versionTag, nextSteps, tags, status, notes).',
      inputSchema: {
        conversationId: z.string().describe('Conversation UUID.'),
        title: z.string().optional().describe('Concise, descriptive session title.'),
        summary: z.string().describe('Clear executive summary covering requirements, completion, deliverables, and version progression.'),
        whatWasDone: z.array(z.string()).optional().describe('Bullet points of concrete actions and achievements per phase.'),
        versionTag: z.string().optional().describe('Version or milestone tag (e.g. v1.2.0, Stage 2, Iter #4).'),
        versionProgression: z.array(z.string()).optional().describe('Ordered version/stage progression chain across the session.'),
        nextSteps: z.array(z.string()).optional().describe('Follow-up actions or open items.'),
        tags: z.array(z.string()).optional().describe('Category or topic tags.'),
        status: z.enum(['completed', 'in_progress', 'paused', 'archived']).optional(),
        notes: z.string().optional().describe('Additional notes.'),
      },
    },
    async (args) => {
      const updated = await updateSessionOverride(args.conversationId, {
        title: args.title,
        summary: args.summary,
        whatWasDone: args.whatWasDone,
        versionTag: args.versionTag,
        versionProgression: args.versionProgression,
        nextSteps: args.nextSteps,
        tags: args.tags,
        status: args.status,
        notes: args.notes,
        digestSource: 'ai',
      });

      if (!updated) {
        return {
          isError: true,
          content: [{ type: 'text', text: `未能找到或更新会话 ${args.conversationId}` }],
        };
      }

      return {
        content: [
          {
            type: 'text',
            text: `已保存会话 [${updated.title}](conversation://${updated.conversationId}) 的 AI 精炼摘要（版本：${updated.versionTag}）。`,
          },
        ],
      };
    }
  );

  // 6. export_project_changelog (Model tool)
  server.registerTool(
    'export_project_changelog',
    {
      title: 'Export Project Changelog',
      description:
        'Generate a structured Markdown summary and version changelog across a project (or all projects) with clickable conversation:// and file:// links.',
      inputSchema: {
        projectId: z.string().optional().describe('Optional project ID; omit to export all projects.'),
      },
    },
    async (args) => {
      const { store, projects } = await indexAllConversations();
      const markdown = generateProjectChangelogMarkdown(store, projects, {
        projectId: args.projectId,
      });
      return {
        content: [{ type: 'text', text: markdown }],
      };
    }
  );

  // ==================== APP-ONLY TOOLS ====================

  // 7. app_get_dashboard_data
  registerAppTool(
    server,
    'app_get_dashboard_data',
    {
      title: 'App Get Dashboard Data',
      description: 'Internal UI tool: returns all project summaries and session card rows.',
      inputSchema: {
        forceRefresh: z.boolean().optional(),
        includeArchived: z.boolean().optional(),
        includeSubagents: z.boolean().optional(),
      },
      _meta: {
        ui: {
          visibility: ['app'],
        },
      },
    },
    async (args) => {
      const { store, projects } = await indexAllConversations({
        forceRefresh: Boolean(args.forceRefresh),
      });
      const payload = buildDashboardPayload(store, projects, {
        includeArchived: args.includeArchived ?? true,
        includeSubagents: args.includeSubagents ?? false,
      });
      return {
        content: [{ type: 'text', text: `Loaded ${payload.sessions.length} sessions.` }],
        structuredContent: payload as unknown as Record<string, unknown>,
      };
    }
  );

  // 8. app_get_session_detail
  registerAppTool(
    server,
    'app_get_session_detail',
    {
      title: 'App Get Session Detail',
      description: 'Internal UI tool: returns full digest details for a conversation.',
      inputSchema: {
        conversationId: z.string(),
      },
      _meta: {
        ui: {
          visibility: ['app'],
        },
      },
    },
    async (args) => {
      const store = loadStore(getDataDir());
      let digest = store.sessions[args.conversationId];
      if (!digest) {
        const res = await indexAllConversations();
        digest = res.store.sessions[args.conversationId];
      }
      if (!digest) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Session not found: ${args.conversationId}` }],
        };
      }
      return {
        content: [{ type: 'text', text: digest.title }],
        structuredContent: { digest } as unknown as Record<string, unknown>,
      };
    }
  );

  // 9. app_update_session
  registerAppTool(
    server,
    'app_update_session',
    {
      title: 'App Update Session',
      description: 'Internal UI tool: persists user edits, tags, version tag, and star/pin/archive state.',
      inputSchema: {
        conversationId: z.string(),
        patch: z.object({
          title: z.string().optional(),
          summary: z.string().optional(),
          whatWasDone: z.array(z.string()).optional(),
          versionTag: z.string().optional(),
          nextSteps: z.array(z.string()).optional(),
          status: z.enum(['completed', 'in_progress', 'paused', 'archived']).optional(),
          tags: z.array(z.string()).optional(),
          notes: z.string().optional(),
          starred: z.boolean().optional(),
          pinned: z.boolean().optional(),
          archived: z.boolean().optional(),
        }),
      },
      _meta: {
        ui: {
          visibility: ['app'],
        },
      },
    },
    async (args) => {
      const hasContentEdit =
        args.patch.title !== undefined ||
        args.patch.summary !== undefined ||
        args.patch.versionTag !== undefined ||
        args.patch.notes !== undefined ||
        args.patch.whatWasDone !== undefined;

      const updated = await updateSessionOverride(args.conversationId, {
        ...args.patch,
        ...(hasContentEdit ? { digestSource: 'manual' as const } : {}),
      });

      if (!updated) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Session not found: ${args.conversationId}` }],
        };
      }

      return {
        content: [{ type: 'text', text: `Updated ${updated.title}` }],
        structuredContent: { digest: updated } as unknown as Record<string, unknown>,
      };
    }
  );

  // 10. app_read_deliverable
  registerAppTool(
    server,
    'app_read_deliverable',
    {
      title: 'App Read Deliverable',
      description: 'Internal UI tool: safely reads text or image deliverables for in-app preview.',
      inputSchema: {
        filePath: z.string(),
      },
      _meta: {
        ui: {
          visibility: ['app'],
        },
      },
    },
    async (args) => {
      const store = loadStore(getDataDir());
      const knownWorkspaces = new Set<string>();
      for (const s of Object.values(store.sessions)) {
        if (s.workspacePath) knownWorkspaces.add(s.workspacePath);
      }

      if (!isAllowedDeliverablePath(args.filePath, knownWorkspaces)) {
        return {
          isError: true,
          content: [{ type: 'text', text: 'Access denied: file is outside Antigravity brain or project workspaces.' }],
        };
      }

      if (!fs.existsSync(args.filePath)) {
        return {
          isError: true,
          content: [{ type: 'text', text: 'File does not exist on disk.' }],
        };
      }

      const st = fs.statSync(args.filePath);
      if (!st.isFile()) {
        return {
          isError: true,
          content: [{ type: 'text', text: 'Target path is not a file.' }],
        };
      }

      const ext = path.extname(args.filePath).toLowerCase();
      const imageMime = IMAGE_MIME[ext];
      if (imageMime) {
        if (st.size > 2 * 1024 * 1024) {
          return {
            content: [{ type: 'text', text: 'Image exceeds 2 MB inline preview limit.' }],
            structuredContent: {
              kind: 'binary',
              name: path.basename(args.filePath),
              sizeBytes: st.size,
              message: '图片超过 2 MB 内联预览上限，请使用“在侧边栏打开”或本地查看。',
            },
          };
        }
        const b64 = fs.readFileSync(args.filePath).toString('base64');
        return {
          content: [{ type: 'text', text: `Image preview: ${path.basename(args.filePath)}` }],
          structuredContent: {
            kind: 'image',
            name: path.basename(args.filePath),
            mimeType: imageMime,
            sizeBytes: st.size,
            dataUrl: `data:${imageMime};base64,${b64}`,
          },
        };
      }

      // Check if binary
      const maxRead = Math.min(st.size, 128 * 1024);
      const fd = fs.openSync(args.filePath, 'r');
      const buf = Buffer.alloc(maxRead);
      fs.readSync(fd, buf, 0, maxRead, 0);
      fs.closeSync(fd);

      const isBinary = buf.includes(0);
      if (isBinary) {
        return {
          content: [{ type: 'text', text: `Binary file: ${path.basename(args.filePath)}` }],
          structuredContent: {
            kind: 'binary',
            name: path.basename(args.filePath),
            sizeBytes: st.size,
            message: '二进制文档不支持文本内联预览，请点击右上角在系统/侧边栏中打开。',
          },
        };
      }

      return {
        content: [{ type: 'text', text: `Text preview: ${path.basename(args.filePath)}` }],
        structuredContent: {
          kind: ext === '.md' || ext === '.mdx' ? 'markdown' : 'text',
          name: path.basename(args.filePath),
          ext,
          sizeBytes: st.size,
          truncated: st.size > 128 * 1024,
          text: buf.toString('utf8'),
        },
      };
    }
  );

  // 11. app_export_markdown
  registerAppTool(
    server,
    'app_export_markdown',
    {
      title: 'App Export Markdown',
      description: 'Internal UI tool: builds downloadable Markdown changelog report.',
      inputSchema: {
        projectId: z.string().optional(),
        conversationIds: z.array(z.string()).optional(),
      },
      _meta: {
        ui: {
          visibility: ['app'],
        },
      },
    },
    async (args) => {
      const { store, projects } = await indexAllConversations();
      const markdown = generateProjectChangelogMarkdown(store, projects, {
        projectId: args.projectId,
        conversationIds: args.conversationIds,
      });
      return {
        content: [{ type: 'text', text: 'Markdown report ready.' }],
        structuredContent: { markdown },
      };
    }
  );

  return server;
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isEntrypoint) {
  const server = createDigestServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
