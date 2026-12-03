import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { GitCommitInfo, GitRepoInfo } from './types.js';

function readManifestVersion(workspacePath: string): { version?: string; source?: string } {
  // 1. plugin.json
  const pluginJson = path.join(workspacePath, 'plugin.json');
  if (fs.existsSync(pluginJson)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(pluginJson, 'utf8')) as { version?: string };
      if (parsed.version) return { version: `v${parsed.version.replace(/^v/i, '')}`, source: 'plugin.json' };
    } catch {
      // ignore
    }
  }
  // 2. package.json
  const pkgJson = path.join(workspacePath, 'package.json');
  if (fs.existsSync(pkgJson)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(pkgJson, 'utf8')) as { version?: string };
      if (parsed.version) return { version: `v${parsed.version.replace(/^v/i, '')}`, source: 'package.json' };
    } catch {
      // ignore
    }
  }
  // 3. pyproject.toml
  const pyproject = path.join(workspacePath, 'pyproject.toml');
  if (fs.existsSync(pyproject)) {
    try {
      const txt = fs.readFileSync(pyproject, 'utf8');
      const m = txt.match(/^\s*version\s*=\s*["']([^"']+)["']/m);
      if (m) return { version: `v${m[1].replace(/^v/i, '')}`, source: 'pyproject.toml' };
    } catch {
      // ignore
    }
  }
  // 4. Cargo.toml
  const cargo = path.join(workspacePath, 'Cargo.toml');
  if (fs.existsSync(cargo)) {
    try {
      const txt = fs.readFileSync(cargo, 'utf8');
      const m = txt.match(/^\s*version\s*=\s*["']([^"']+)["']/m);
      if (m) return { version: `v${m[1].replace(/^v/i, '')}`, source: 'Cargo.toml' };
    } catch {
      // ignore
    }
  }
  // 5. VERSION file
  const versionFile = path.join(workspacePath, 'VERSION');
  if (fs.existsSync(versionFile)) {
    try {
      const v = fs.readFileSync(versionFile, 'utf8').trim().split(/\s+/)[0];
      if (v) return { version: v.startsWith('v') ? v : `v${v}`, source: 'VERSION' };
    } catch {
      // ignore
    }
  }
  return {};
}

function runGit(cwd: string, args: string[]): string | null {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      timeout: 2000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}

export function inspectWorkspaceGit(workspacePath: string): GitRepoInfo {
  const empty: GitRepoInfo = {
    workspacePath,
    isGitRepo: false,
    commits: [],
    tagMap: {},
  };

  if (!workspacePath || !fs.existsSync(workspacePath)) {
    return empty;
  }

  const manifest = readManifestVersion(workspacePath);
  const gitCheck = runGit(workspacePath, ['rev-parse', '--is-inside-work-tree']);
  if (gitCheck !== 'true') {
    return {
      ...empty,
      manifestVersion: manifest.version,
      manifestSource: manifest.source,
    };
  }

  const branch = runGit(workspacePath, ['rev-parse', '--abbrev-ref', 'HEAD']) || undefined;

  // Map commit hash -> tags
  const tagMap: Record<string, string[]> = {};
  const tagOut = runGit(workspacePath, [
    'for-each-ref',
    '--sort=-creatordate',
    '--format=%(objectname)%09%(refname:short)',
    'refs/tags',
  ]);
  let latestTag: string | undefined;
  if (tagOut) {
    for (const line of tagOut.split('\n')) {
      const [objHash, tagName] = line.split('\t');
      if (!tagName) continue;
      if (!latestTag) latestTag = tagName;
      // Dereference annotated tags when possible
      const commitHash = runGit(workspacePath, ['rev-list', '-n', '1', tagName]) || objHash;
      if (!tagMap[commitHash]) tagMap[commitHash] = [];
      tagMap[commitHash].push(tagName);
    }
  }

  const commits: GitCommitInfo[] = [];
  const logOut = runGit(workspacePath, [
    'log',
    '-n',
    '150',
    '--format=%H%x1f%h%x1f%aI%x1f%an%x1f%s',
  ]);
  if (logOut) {
    for (const line of logOut.split('\n')) {
      if (!line.trim()) continue;
      const [hash, shortHash, date, author, ...subjectParts] = line.split('\x1f');
      if (!hash) continue;
      const subject = subjectParts.join('\x1f').trim();
      commits.push({
        hash,
        shortHash,
        date,
        author,
        subject,
        tags: tagMap[hash] || [],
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
    tagMap,
  };
}

export function matchCommitsToSession(
  repoInfo: GitRepoInfo,
  startedAt: string,
  updatedAt: string
): GitCommitInfo[] {
  if (!repoInfo.isGitRepo || repoInfo.commits.length === 0) return [];
  const startMs = Date.parse(startedAt || updatedAt);
  const endMs = Date.parse(updatedAt || startedAt);
  if (Number.isNaN(startMs) || Number.isNaN(endMs)) return [];

  const windowStart = startMs - 2 * 60 * 1000;
  const windowEnd = endMs + 10 * 60 * 1000;

  return repoInfo.commits.filter((c) => {
    const cMs = Date.parse(c.date);
    return !Number.isNaN(cMs) && cMs >= windowStart && cMs <= windowEnd;
  });
}

export function extractVersionTokens(text: string): string[] {
  if (!text) return [];
  const found = new Set<string>();
  const patterns = [
    /\bv\d+\.\d+(?:\.\d+)?(?:-[a-zA-Z0-9.]+)?\b/g,
    /\b\d+\.\d+\.\d+(?:-[a-zA-Z0-9.]+)?\b/g,
    /\b(?:Stage|Phase|Milestone)\s*\d+(?:\.\d+)?\b/gi,
    /迭代\s*#?\d+/g,
  ];
  for (const re of patterns) {
    const matches = text.match(re);
    if (matches) {
      for (const m of matches) {
        const clean = m.trim();
        // Filter out false positive IP-like or port-like numbers
        if (/^\d+\.\d+\.\d+$/.test(clean)) {
          const first = Number(clean.split('.')[0]);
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
