import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
  type McpUiHostCapabilities,
  type McpUiHostContext,
} from '@modelcontextprotocol/ext-apps';
import { z } from 'zod';
import type { DashboardPayload, SessionDigest } from '../../src/core/types';

export interface HostBridgeState {
  connected: boolean;
  capabilities: McpUiHostCapabilities | undefined;
  context: McpUiHostContext | undefined;
  initialFilter?: {
    projectId?: string;
    search?: string;
    sessionId?: string;
    view?: 'timeline' | 'versions' | 'cards';
  };
  initialPayload?: DashboardPayload;
}

const ToggleAuxPaneResultSchema = z.object({ isError: z.boolean().optional() }).passthrough();

class McpBridge {
  private app: App;
  private initialized = false;
  private listeners = new Set<() => void>();
  public state: HostBridgeState = {
    connected: false,
    capabilities: undefined,
    context: undefined,
  };

  constructor() {
    this.app = new App({ name: 'Session Digest', version: '1.0.0' }, {});
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit() {
    for (const fn of this.listeners) fn();
  }

  async init(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;

    // Register handlers BEFORE connect() so no notification is missed
    this.app.ontoolinput = ({ arguments: args }) => {
      if (args && typeof args === 'object') {
        const a = args as Record<string, unknown>;
        this.state.initialFilter = {
          projectId: typeof a.projectId === 'string' ? a.projectId : undefined,
          search: typeof a.search === 'string' ? a.search : undefined,
          sessionId: typeof a.sessionId === 'string' ? a.sessionId : undefined,
          view:
            a.view === 'timeline' || a.view === 'versions' || a.view === 'cards'
              ? a.view
              : undefined,
        };
        this.emit();
      }
    };

    this.app.ontoolresult = (result) => {
      const sc = result?.structuredContent as Record<string, unknown> | undefined;
      if (sc && Array.isArray(sc.projects) && Array.isArray(sc.sessions)) {
        this.state.initialPayload = {
          generatedAt: String(sc.generatedAt || new Date().toISOString()),
          projects: sc.projects as DashboardPayload['projects'],
          sessions: sc.sessions as DashboardPayload['sessions'],
          stats: sc.stats as DashboardPayload['stats'],
        };
        if (sc.initialFilter && typeof sc.initialFilter === 'object') {
          this.state.initialFilter = sc.initialFilter as HostBridgeState['initialFilter'];
        }
        this.emit();
      }
    };

    this.app.onhostcontextchanged = (ctx) => {
      this.state.context = ctx;
      if (ctx.theme) applyDocumentTheme(ctx.theme);
      if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
      this.emit();
    };

    try {
      await this.app.connect();
      this.state.connected = true;
      this.state.capabilities = this.app.getHostCapabilities();
      const ctx = this.app.getHostContext();
      this.state.context = ctx;
      if (ctx?.theme) applyDocumentTheme(ctx.theme);
      if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
      this.emit();
    } catch {
      this.state.connected = false;
      this.emit();
    }
  }

  canMessage(): boolean {
    return Boolean(this.state.capabilities?.message);
  }

  canUpdateContext(): boolean {
    return Boolean(this.state.capabilities?.updateModelContext);
  }

  async fetchDashboardData(opts?: {
    forceRefresh?: boolean;
    includeArchived?: boolean;
    includeSubagents?: boolean;
  }): Promise<DashboardPayload> {
    const res = await this.app.callServerTool({
      name: 'app_get_dashboard_data',
      arguments: opts || {},
    });
    if (res.isError) {
      throw new Error(res.content?.[0]?.type === 'text' ? res.content[0].text : 'Failed to load dashboard');
    }
    return res.structuredContent as unknown as DashboardPayload;
  }

  async fetchSessionDetail(conversationId: string): Promise<SessionDigest> {
    const res = await this.app.callServerTool({
      name: 'app_get_session_detail',
      arguments: { conversationId },
    });
    if (res.isError) {
      throw new Error('Failed to load session detail');
    }
    return (res.structuredContent as { digest: SessionDigest }).digest;
  }

  async updateSession(
    conversationId: string,
    patch: Record<string, unknown>
  ): Promise<SessionDigest> {
    const res = await this.app.callServerTool({
      name: 'app_update_session',
      arguments: { conversationId, patch },
    });
    if (res.isError) {
      throw new Error('Failed to update session');
    }
    return (res.structuredContent as { digest: SessionDigest }).digest;
  }

  async readDeliverable(filePath: string): Promise<Record<string, unknown>> {
    const res = await this.app.callServerTool({
      name: 'app_read_deliverable',
      arguments: { filePath },
    });
    if (res.isError) {
      throw new Error(res.content?.[0]?.type === 'text' ? res.content[0].text : 'Failed to read file');
    }
    return (res.structuredContent || {}) as Record<string, unknown>;
  }

  async exportMarkdown(projectId?: string): Promise<string> {
    const res = await this.app.callServerTool({
      name: 'app_export_markdown',
      arguments: projectId ? { projectId } : {},
    });
    return String((res.structuredContent as { markdown?: string })?.markdown || '');
  }

  async openFileInSidePane(filePath: string): Promise<boolean> {
    try {
      const uri = filePath.startsWith('file://') ? filePath : `file://${encodeURI(filePath)}`;
      const res = await (this.app as unknown as {
        request: (req: { method: string; params: Record<string, unknown> }, schema: unknown) => Promise<{ isError?: boolean }>;
      }).request(
        {
          method: 'com.google.antigravity/toggle-aux-pane',
          params: { tabType: 'fileView', uri },
        },
        ToggleAuxPaneResultSchema
      );
      return !res?.isError;
    } catch {
      return false;
    }
  }

  async sendAiRefineMessage(conversationId: string, title: string): Promise<boolean> {
    if (!this.canMessage()) return false;
    await this.app.sendMessage({
      role: 'user',
      content: [
        {
          type: 'text',
          text: `请调用 \`get_session_digest\`（\`conversationId: "${conversationId}"\`, \`includeExcerpt: true\`）读取会话「${title}」的轨迹和产物，然后使用 \`save_session_digest\` 为它保存更精准的中文摘要、关键完成事项、版本号（\`versionTag\`）与后续建议。`,
        },
      ],
    });
    return true;
  }

  async attachSessionToModelContext(digest: SessionDigest): Promise<boolean> {
    if (!this.canUpdateContext()) return false;
    const deliverables = digest.deliverables
      .slice(0, 8)
      .map((d) => `- ${d.name} (${d.path})`)
      .join('\n');
    await this.app.updateModelContext({
      content: [
        {
          type: 'text',
          text: [
            `[引用会话摘要] ${digest.title} (${digest.versionTag})`,
            `所属项目: ${digest.projectName} (${digest.workspacePath || '无工作区'})`,
            `时间: ${digest.startedAt} ~ ${digest.updatedAt}`,
            `摘要: ${digest.summary}`,
            deliverables ? `交付产物:\n${deliverables}` : '',
          ]
            .filter(Boolean)
            .join('\n'),
        },
      ],
    });
    return true;
  }
}

export const mcpBridge = new McpBridge();
