export type Lang = 'zh' | 'en';

export function formatRelativeTime(iso: string, lang: Lang = 'zh'): string {
  if (!iso) return '-';
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  const diff = Date.now() - ms;
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return lang === 'zh' ? '刚刚' : 'Just now';
  if (mins < 60) return lang === 'zh' ? `${mins}分钟前` : `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return lang === 'zh' ? `${hours}小时前` : `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return lang === 'zh' ? `${days}天前` : `${days}d ago`;
  return new Date(ms).toLocaleDateString(lang === 'zh' ? 'zh-CN' : 'en-US');
}

export function formatDateGroup(iso: string, lang: Lang = 'zh'): string {
  if (!iso) return lang === 'zh' ? '未知日期' : 'Unknown';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const now = new Date();
  const todayStr = now.toDateString();
  const yest = new Date(now);
  yest.setDate(now.getDate() - 1);
  if (d.toDateString() === todayStr) return lang === 'zh' ? '今天' : 'Today';
  if (d.toDateString() === yest.toDateString()) return lang === 'zh' ? '昨天' : 'Yesterday';

  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const weekdays = lang === 'zh' ? ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] : ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  return `${yyyy}-${mm}-${dd} · ${weekdays[d.getDay()]}`;
}

export function formatTimeRange(startedAt: string, updatedAt: string): string {
  const s = startedAt ? new Date(startedAt) : null;
  const e = updatedAt ? new Date(updatedAt) : null;
  if (!s || Number.isNaN(s.getTime())) return '-';
  const fmt = (d: Date) =>
    `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  if (!e || Number.isNaN(e.getTime()) || fmt(s) === fmt(e)) return fmt(s);
  if (s.toDateString() === e.toDateString()) return `${fmt(s)} – ${fmt(e)}`;
  return `${s.getMonth() + 1}/${s.getDate()} ${fmt(s)} – ${e.getMonth() + 1}/${e.getDate()} ${fmt(e)}`;
}

export function formatDuration(ms: number, lang: Lang = 'zh'): string {
  if (!ms || ms < 1000) return lang === 'zh' ? '<1分钟' : '<1m';
  const mins = Math.round(ms / 60000);
  if (mins < 60) return lang === 'zh' ? `${Math.max(1, mins)}分钟` : `${Math.max(1, mins)}m`;
  const h = Math.floor(mins / 60);
  const rem = mins % 60;
  return lang === 'zh' ? `${h}小时${rem ? `${rem}分` : ''}` : `${h}h ${rem}m`;
}

export function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatTokens(tokens: number): string {
  if (!tokens) return '0';
  if (tokens < 1000) return String(tokens);
  if (tokens < 1_000_000) return `${(tokens / 1000).toFixed(1)}K`;
  return `${(tokens / 1_000_000).toFixed(2)}M`;
}

export const CATEGORY_LABELS: Record<string, { zh: string; en: string }> = {
  all: { zh: '全部类型', en: 'All' },
  feature: { zh: '功能开发', en: 'Feature' },
  bugfix: { zh: '排障修复', en: 'Bugfix' },
  architecture: { zh: '架构设计', en: 'Architecture' },
  research: { zh: '调研分析', en: 'Research' },
  devops: { zh: '环境部署', en: 'DevOps' },
  hardware: { zh: '硬件EDA', en: 'Hardware' },
  content: { zh: '文档内容', en: 'Content' },
  general: { zh: '常规会话', en: 'General' },
};

export const KIND_ICON: Record<string, string> = {
  image: 'IMG',
  markdown: 'MD',
  document: 'DOC',
  code: 'CODE',
  web: 'HTML',
  other: 'FILE',
};
