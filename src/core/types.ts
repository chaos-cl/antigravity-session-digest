export type SessionCategory =
  | 'feature'
  | 'bugfix'
  | 'architecture'
  | 'research'
  | 'devops'
  | 'hardware'
  | 'content'
  | 'general';

export type DigestSource = 'auto' | 'ai' | 'manual';

export type ArtifactKind = 'image' | 'markdown' | 'document' | 'code' | 'web' | 'other';

export type PhaseCompletionStatus = 'completed' | 'iterated' | 'in_progress' | 'follow_up';

export interface ConversationIndexRow {
  conversationId: string;
  title: string;
  preview: string;
  stepCount: number;
  lastModifiedTime: string;
  workspaceUris: string[];
  workspacePath: string;
  projectName: string;
  status: string;
  source: string;
  projectId: string;
  parentConversationId: string;
  nestingDepth: number;
  lastUserInputTime: string;
  groupId: string;
}

export interface ConversationAnnotation {
  title?: string;
  archived?: boolean;
  pinned?: boolean;
  starred?: boolean;
  tags?: string[];
  lastUserViewTime?: string;
}

export interface UserRequestItem {
  stepIndex: number;
  createdAt: string;
  text: string;
}

export interface StepChecklistItem {
  title: string;
  status: string;
}

export interface FileTouchEvent {
  path: string;
  relativePath: string;
  name: string;
  ext: string;
  action: 'created' | 'modified';
  timestamp: string;
  turnIndex: number;
  isBrain: boolean;
}

export interface TurnRecord {
  turnIndex: number;
  startedAt: string;
  endedAt: string;
  userText: string;
  plannerReplies: { createdAt: string; content: string }[];
  checkpoints: { createdAt: string; content: string }[];
  fileTouches: FileTouchEvent[];
  latestSteps: StepChecklistItem[];
  commandHighlights: string[];
}

export interface WorkspaceFileChange {
  path: string;
  relativePath: string;
  name: string;
  ext: string;
  action: 'created' | 'modified';
  editCount: number;
  firstTouchedAt: string;
  lastTouchedAt: string;
}

export interface DeliverableArtifact {
  name: string;
  path: string;
  relativePath: string;
  ext: string;
  kind: ArtifactKind;
  sizeBytes: number;
  modifiedAt: string;
  firstTouchedAt?: string;
  summary?: string;
  purpose?: string;
  editCount?: number;
  phaseIndexes?: number[];
  source: 'brain' | 'workspace';
  action?: 'created' | 'modified';
}

export interface DeliverableStats {
  total: number;
  docs: number;
  webAndImages: number;
  code: number;
  other: number;
}

export interface IteratedDeliverable {
  name: string;
  relativePath: string;
  path: string;
  versionCount: number;
  history: {
    phaseIndex: number;
    timestamp: string;
    action: 'created' | 'modified';
  }[];
}

export interface GitCommitInfo {
  hash: string;
  shortHash: string;
  date: string;
  author: string;
  subject: string;
  tags: string[];
}

export interface GitRepoInfo {
  workspacePath: string;
  isGitRepo: boolean;
  branch?: string;
  manifestVersion?: string;
  manifestSource?: string;
  latestTag?: string;
  commits: GitCommitInfo[];
  tagMap: Record<string, string[]>;
}

export interface WorkPhase {
  phaseIndex: number;
  dateKey: string;
  startedAt: string;
  endedAt: string;
  activeDurationMs: number;
  turnCount: number;
  title: string;
  requirement: string;
  subRequirements: string[];
  completionStatus: PhaseCompletionStatus;
  outcome: string;
  stepsProgress?: {
    done: number;
    total: number;
    items: string[];
  };
  versionLabel?: string;
  deliverables: DeliverableArtifact[];
  gitCommits: GitCommitInfo[];
}

export interface PhaseHighlight {
  phaseIndex: number;
  dateKey: string;
  title: string;
  completionStatus: PhaseCompletionStatus;
  deliverableCount: number;
}

export interface CompletionStats {
  completed: number;
  iterated: number;
  inProgress: number;
  followUp: number;
}

export interface SessionMilestone {
  timestamp: string;
  kind: 'request' | 'checkpoint' | 'deliverable' | 'commit' | 'conclusion';
  label: string;
  detail?: string;
}

export interface TranscriptStats {
  startedAt?: string;
  endedAt?: string;
  durationMs: number;
  activeDurationMs: number;
  spanDays: number;
  turnCount: number;
  stepCount: number;
  models: string[];
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  userRequests: UserRequestItem[];
  turns: TurnRecord[];
  checkpoints: { createdAt: string; content: string }[];
  plannerConclusions: { createdAt: string; content: string }[];
  workspaceFiles: WorkspaceFileChange[];
  fileTouches: FileTouchEvent[];
  artifactSummaries: Record<string, string>;
  commandHighlights: string[];
}

export interface SessionOverride {
  title?: string;
  summary?: string;
  whatWasDone?: string[];
  deliverablesNote?: string;
  versionTag?: string;
  versionProgression?: string[];
  phasesOverride?: Array<{
    phaseIndex: number;
    requirement?: string;
    outcome?: string;
    completionStatus?: PhaseCompletionStatus;
    versionLabel?: string;
  }>;
  nextSteps?: string[];
  status?: 'completed' | 'in_progress' | 'paused' | 'archived';
  tags?: string[];
  notes?: string;
  starred?: boolean;
  pinned?: boolean;
  archived?: boolean;
  digestSource?: DigestSource;
  updatedAt: string;
}

export interface SessionDigest {
  conversationId: string;
  projectId: string;
  projectName: string;
  workspacePath: string;
  parentConversationId: string;
  isSubagent: boolean;

  title: string;
  goal: string;
  summary: string;
  whatWasDone: string[];
  finalConclusion: string;
  nextSteps: string[];
  notes: string;
  digestSource: DigestSource;
  category: SessionCategory;
  tags: string[];

  startedAt: string;
  updatedAt: string;
  durationMs: number;
  activeDurationMs: number;
  spanDays: number;
  turnCount: number;
  stepCount: number;
  runState: string;
  workStatus: 'completed' | 'in_progress' | 'paused' | 'archived';

  starred: boolean;
  pinned: boolean;
  archived: boolean;

  iterationNumber: number;
  versionTag: string;
  detectedVersions: string[];
  versionProgression: string[];
  gitBranch?: string;
  gitCommits: GitCommitInfo[];

  models: string[];
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;

  phaseCount: number;
  phases: WorkPhase[];
  completionStats: CompletionStats;
  deliverableStats: DeliverableStats;
  iteratedDeliverables: IteratedDeliverable[];

  milestones: SessionMilestone[];
  deliverables: DeliverableArtifact[];
  brainDirPath: string;
  transcriptPath: string;

  fingerprint: {
    transcriptMtimeMs: number;
    transcriptSize: number;
    brainMtimeMs: number;
    dbLastModifiedTime: string;
    annotationMtimeMs: number;
  };
}

export interface VersionMilestoneGroup {
  versionTag: string;
  iterationRange: string;
  sessionCount: number;
  deliverableCount: number;
  commitCount: number;
  latestAt: string;
  earliestAt: string;
  sessionIds: string[];
  highlights: string[];
}

export interface ProjectSummary {
  projectId: string;
  projectName: string;
  workspacePath: string;
  currentVersion: string;
  manifestVersion?: string;
  gitBranch?: string;
  latestTag?: string;
  sessionCount: number;
  subagentCount: number;
  deliverableCount: number;
  commitCount: number;
  totalTokens: number;
  latestActivityAt: string;
  earliestActivityAt: string;
  versionTimeline: VersionMilestoneGroup[];
}

export interface DigestStoreData {
  schemaVersion: number;
  lastIndexedAt: string;
  sessions: Record<string, SessionDigest>;
  overrides: Record<string, SessionOverride>;
}

export interface SessionCardView {
  conversationId: string;
  projectId: string;
  projectName: string;
  workspacePath: string;
  parentConversationId: string;
  isSubagent: boolean;
  title: string;
  goal: string;
  summary: string;
  whatWasDone: string[];
  digestSource: DigestSource;
  category: SessionCategory;
  tags: string[];
  startedAt: string;
  updatedAt: string;
  durationMs: number;
  activeDurationMs: number;
  spanDays: number;
  turnCount: number;
  stepCount: number;
  runState: string;
  workStatus: 'completed' | 'in_progress' | 'paused' | 'archived';
  starred: boolean;
  pinned: boolean;
  archived: boolean;
  iterationNumber: number;
  versionTag: string;
  versionProgression: string[];
  gitBranch?: string;
  commitCount: number;
  models: string[];
  totalTokens: number;
  phaseCount: number;
  phaseHighlights: PhaseHighlight[];
  completionStats: CompletionStats;
  deliverableStats: DeliverableStats;
  deliverableCount: number;
  deliverablesPreview: DeliverableArtifact[];
}

export interface DashboardPayload {
  generatedAt: string;
  projects: ProjectSummary[];
  sessions: SessionCardView[];
  stats: {
    totalProjects: number;
    totalSessions: number;
    totalSubagents: number;
    totalDeliverables: number;
    totalCommits: number;
    thisWeekSessions: number;
    aiRefinedCount: number;
  };
}
