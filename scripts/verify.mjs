import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const ROOT = path.resolve(import.meta.dirname, '..');
const TEMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'session-digest-verify-'));
const TEMP_DATA_DIR = path.join(TEMP_ROOT, 'plugin_data');
const TEMP_APP_DIR = path.join(TEMP_ROOT, 'antigravity_data');
const TEMP_WS_SINGLE = path.join(TEMP_ROOT, 'ws-alpha');
const TEMP_WS_MULTI = path.join(TEMP_ROOT, 'ws-beta');

const CONV_SINGLE = '11111111-1111-4111-8111-111111111111';
const CONV_MULTI = '22222222-2222-4222-8222-222222222222';

function createSyntheticFixtures() {
  fs.mkdirSync(TEMP_DATA_DIR, { recursive: true });
  fs.mkdirSync(TEMP_APP_DIR, { recursive: true });
  fs.mkdirSync(TEMP_WS_SINGLE, { recursive: true });
  fs.mkdirSync(TEMP_WS_MULTI, { recursive: true });

  // Workspace manifests
  fs.writeFileSync(
    path.join(TEMP_WS_SINGLE, 'package.json'),
    JSON.stringify({ name: 'ws-alpha', version: '1.2.0' })
  );
  fs.writeFileSync(
    path.join(TEMP_WS_MULTI, 'package.json'),
    JSON.stringify({ name: 'ws-beta', version: '2.4.1' })
  );

  // Deliverable files on disk for purpose extraction
  const alphaDoc = path.join(TEMP_WS_SINGLE, 'architecture.md');
  fs.writeFileSync(alphaDoc, '# Alpha Service Architecture Guide\n\nDetailed design notes.\n');

  const betaDoc = path.join(TEMP_WS_MULTI, 'report.md');
  fs.writeFileSync(betaDoc, '# Beta Platform Audit & Fix Report\n\nSummary of findings.\n');

  const betaScript = path.join(TEMP_WS_MULTI, 'sync_worker.py');
  fs.writeFileSync(
    betaScript,
    '#!/usr/bin/env python3\n"""\nBeta Sync Worker for daily batch reconciliation\n"""\nprint("ok")\n'
  );

  // Brain directories + transcript.jsonl
  const singleBrain = path.join(TEMP_APP_DIR, 'brain', CONV_SINGLE);
  const singleLogs = path.join(singleBrain, '.system_generated', 'logs');
  fs.mkdirSync(singleLogs, { recursive: true });
  fs.writeFileSync(path.join(singleBrain, 'summary_diagram.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  const singleLines = [
    {
      step_index: 0,
      type: 'USER_INPUT',
      created_at: '2026-12-01T02:00:00Z',
      content: '<USER_REQUEST>\nDesign the Alpha service architecture and produce documentation.\n</USER_REQUEST>',
    },
    {
      step_index: 1,
      type: 'PLANNER_RESPONSE',
      created_at: '2026-12-01T02:04:00Z',
      model: 'gemini-4-pro',
      input_tokens: 1200,
      output_tokens: 450,
      content: 'Completed the Alpha architecture design and generated architecture.md.',
      tool_calls: [
        {
          name: 'write_file',
          args: {
            Path: JSON.stringify(alphaDoc),
          },
        },
      ],
    },
  ];
  fs.writeFileSync(
    path.join(singleLogs, 'transcript.jsonl'),
    singleLines.map((l) => JSON.stringify(l)).join('\n') + '\n'
  );

  // Multi-day, 3-phase synthetic session with credential redaction & iterated file
  const multiBrain = path.join(TEMP_APP_DIR, 'brain', CONV_MULTI);
  const multiLogs = path.join(multiBrain, '.system_generated', 'logs');
  fs.mkdirSync(multiLogs, { recursive: true });
  const multiLines = [
    // Phase 1: Day 1
    {
      step_index: 0,
      type: 'USER_INPUT',
      created_at: '2026-11-28T02:00:00Z',
      content: '<USER_REQUEST>\n/goal Audit Beta platform data gaps using db root/demo-secret-123 on 10.20.30.40 and write initial report.\n</USER_REQUEST>',
    },
    {
      step_index: 1,
      type: 'PLANNER_RESPONSE',
      created_at: '2026-11-28T02:18:00Z',
      model: 'gemini-4-pro',
      input_tokens: 3000,
      output_tokens: 900,
      content: '已完成初期审计并输出报告 report.md，梳理了 3 处数据缺口。',
      tool_calls: [
        { name: 'write_file', args: { Path: JSON.stringify(betaDoc) } },
        { name: 'write_file', args: { Path: JSON.stringify(betaScript) } },
        {
          name: 'update_steps',
          args: {
            steps: JSON.stringify([
              { title: 'Audit database gaps', status: 'done' },
              { title: 'Generate audit report', status: 'done' },
            ]),
          },
        },
      ],
    },
    // Phase 2: Day 2 (> 24 hours later)
    {
      step_index: 2,
      type: 'USER_INPUT',
      created_at: '2026-11-29T04:00:00Z',
      content: '<USER_REQUEST>\n修复 sync_worker.py 的批处理报错并补充重试逻辑。\n</USER_REQUEST>',
    },
    {
      step_index: 3,
      type: 'PLANNER_RESPONSE',
      created_at: '2026-11-29T04:22:00Z',
      model: 'gemini-4-pro',
      input_tokens: 2500,
      output_tokens: 800,
      content: '已定位并修复 sync_worker.py 重试逻辑异常，测试全部通过。',
      tool_calls: [{ name: 'edit_file', args: { Path: JSON.stringify(betaScript) } }],
    },
    // Phase 3: Day 3 (> 20 hours later)
    {
      step_index: 4,
      type: 'USER_INPUT',
      created_at: '2026-11-30T03:10:00Z',
      content: '<USER_REQUEST>\n更新 report.md 加入 Stage 2 压测验证结果。\n</USER_REQUEST>',
    },
    {
      step_index: 5,
      type: 'PLANNER_RESPONSE',
      created_at: '2026-11-30T03:35:00Z',
      model: 'gemini-4-pro',
      input_tokens: 2100,
      output_tokens: 700,
      content: '已完成 Stage 2 压测验证并更新 report.md 交付文档。',
      tool_calls: [{ name: 'edit_file', args: { Path: JSON.stringify(betaDoc) } }],
    },
  ];
  fs.writeFileSync(
    path.join(multiLogs, 'transcript.jsonl'),
    multiLines.map((l) => JSON.stringify(l)).join('\n') + '\n'
  );

  // SQLite conversation_summaries.db
  const dbPath = path.join(TEMP_APP_DIR, 'conversation_summaries.db');
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE conversation_summaries (
      conversation_id TEXT PRIMARY KEY,
      title TEXT NOT NULL DEFAULT "",
      preview TEXT NOT NULL DEFAULT "",
      step_count INTEGER NOT NULL DEFAULT 0,
      last_modified_time TEXT NOT NULL,
      workspace_uris TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT "",
      source TEXT NOT NULL DEFAULT "",
      project_id TEXT NOT NULL DEFAULT "",
      parent_conversation_id TEXT NOT NULL DEFAULT "",
      nesting_depth INTEGER NOT NULL DEFAULT 0,
      last_user_input_time TEXT NOT NULL,
      group_id TEXT NOT NULL DEFAULT ""
    );
  `);
  const insert = db.prepare(`
    INSERT INTO conversation_summaries (
      conversation_id, title, preview, step_count, last_modified_time,
      workspace_uris, status, source, project_id, parent_conversation_id,
      nesting_depth, last_user_input_time, group_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', 0, ?, '')
  `);
  insert.run(
    CONV_SINGLE,
    'Alpha Architecture Design',
    'Design the Alpha service architecture',
    2,
    '2026-12-01T02:04:00Z',
    JSON.stringify([`file://${TEMP_WS_SINGLE}`]),
    'CASCADE_RUN_STATUS_IDLE',
    'test',
    'proj-alpha',
    '2026-12-01T02:00:00Z'
  );
  insert.run(
    CONV_MULTI,
    'Beta Multi-Day Audit & Fix',
    'Audit Beta platform data gaps',
    6,
    '2026-11-30T03:35:00Z',
    JSON.stringify([`file://${TEMP_WS_MULTI}`]),
    'CASCADE_RUN_STATUS_IDLE',
    'test',
    'proj-beta',
    '2026-11-28T02:00:00Z'
  );
  db.close();
}

async function main() {
  createSyntheticFixtures();
  const testEnv = {
    ...process.env,
    ANTIGRAVITY_APP_DATA_DIR: TEMP_APP_DIR,
    SESSION_DIGEST_DATA_DIR: TEMP_DATA_DIR,
    PLUGIN_DATA: TEMP_DATA_DIR,
  };

  console.log('1. Checking built artifacts...');
  const serverMjs = path.join(ROOT, 'dist', 'server.mjs');
  const hookMjs = path.join(ROOT, 'dist', 'hook-runner.mjs');
  const appHtml = path.join(ROOT, 'dist', 'app.html');
  assert.ok(fs.existsSync(serverMjs), 'dist/server.mjs missing');
  assert.ok(fs.existsSync(hookMjs), 'dist/hook-runner.mjs missing');
  assert.ok(fs.existsSync(appHtml), 'dist/app.html missing');
  const htmlSize = fs.statSync(appHtml).size;
  console.log(`   dist/app.html size: ${(htmlSize / 1024).toFixed(1)} KB`);
  assert.ok(htmlSize > 10_000 && htmlSize < 1024 * 1024, `Unexpected app.html size: ${htmlSize}`);

  console.log('2. Testing Stop hook wrapper...');
  const t0 = Date.now();
  const hookOut = execFileSync(path.join(ROOT, 'bin', 'hook-stop.sh'), [], {
    input: JSON.stringify({
      conversationId: CONV_SINGLE,
      hookEventName: 'Stop',
    }),
    env: testEnv,
    encoding: 'utf8',
    timeout: 5000,
  });
  const hookElapsed = Date.now() - t0;
  assert.equal(hookOut.trim(), '{}', `Expected '{}' from hook-stop.sh, got: ${hookOut}`);
  console.log(`   hook-stop.sh returned '{}' in ${hookElapsed}ms`);

  await new Promise((r) => setTimeout(r, 1000));
  const hookStorePath = path.join(TEMP_DATA_DIR, 'session-digest-store.json');
  assert.ok(fs.existsSync(hookStorePath), 'Background hook-runner did not create store JSON');
  const hookStore = JSON.parse(fs.readFileSync(hookStorePath, 'utf8'));
  const single = hookStore.sessions[CONV_SINGLE];
  assert.ok(single, 'Single conversation digest missing after Stop hook');
  assert.ok(single.deliverables.length >= 2, 'Expected deliverables for Alpha session');
  console.log(`   Hook indexed "${single.title}" (${single.deliverables.length} deliverables, ver=${single.versionTag})`);

  console.log('3. Testing MCP stdio JSON-RPC round-trip on synthetic multi-day fixtures...');
  const child = spawn(path.join(ROOT, 'bin', 'run-server.sh'), [], {
    env: testEnv,
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let stderrBuf = '';
  child.stderr.on('data', (d) => {
    stderrBuf += d.toString();
  });

  const pending = new Map();
  let stdoutBuf = '';
  child.stdout.on('data', (chunk) => {
    stdoutBuf += chunk.toString();
    const lines = stdoutBuf.split('\n');
    stdoutBuf = lines.pop() || '';
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const msg = JSON.parse(line);
        if (msg.id !== undefined && pending.has(msg.id)) {
          const { resolve, reject } = pending.get(msg.id);
          pending.delete(msg.id);
          if (msg.error) reject(new Error(JSON.stringify(msg.error)));
          else resolve(msg.result);
        }
      } catch {
        // ignore
      }
    }
  });

  let nextId = 1;
  const rpc = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`RPC timeout on ${method}. stderr=${stderrBuf}`));
      }, 15000);
      pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });

  const notify = (method, params = {}) => {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  };

  try {
    const initRes = await rpc('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'verify-script', version: '2.0.0' },
    });
    assert.equal(initRes.serverInfo.name, 'session-digest');
    notify('notifications/initialized', {});

    const toolsRes = await rpc('tools/list');
    const toolNames = toolsRes.tools.map((t) => t.name);
    assert.ok(toolNames.includes('open_session_dashboard'));
    assert.ok(toolNames.includes('app_get_dashboard_data'));
    assert.ok(toolNames.includes('save_session_digest'));

    const resList = await rpc('resources/list');
    assert.ok(resList.resources.some((r) => r.uri === 'ui://session-digest/app.html'));

    const readUi = await rpc('resources/read', { uri: 'ui://session-digest/app.html' });
    assert.equal(readUi.contents[0].mimeType, 'text/html;profile=mcp-app');

    const dashCall = await rpc('tools/call', { name: 'open_session_dashboard', arguments: {} });
    const sc = dashCall.structuredContent;
    assert.equal(sc.stats.totalProjects, 2);
    assert.equal(sc.stats.totalSessions, 2);

    const multiRes = await rpc('tools/call', {
      name: 'app_get_session_detail',
      arguments: { conversationId: CONV_MULTI },
    });
    const multi = multiRes.structuredContent.digest;
    console.log(
      `   Multi-day check: phases=${multi.phaseCount}, spanDays=${multi.spanDays}, activeMin=${Math.round(multi.activeDurationMs / 60000)}m, iterated=${multi.iteratedDeliverables.length}`
    );
    assert.equal(multi.phaseCount, 3, 'Expected 3 distinct phases');
    assert.equal(multi.spanDays, 3, 'Expected 3 calendar days');
    assert.ok(multi.activeDurationMs < 2 * 3600 * 1000, 'Active duration should not count multi-day idle gaps');
    assert.equal(multi.iteratedDeliverables.length, 2, 'Expected report.md and sync_worker.py iterated across phases');
    assert.ok(!JSON.stringify(multi).includes('demo-secret-123'), 'Inline credentials must be redacted');
    assert.ok(!JSON.stringify(multi).includes('10.20.30.40'), 'IP addresses must be masked');
    assert.ok(
      multi.deliverables.some((d) => d.purpose && d.purpose.includes('Beta Platform Audit')),
      'Expected Markdown H1 purpose extracted'
    );
    assert.ok(
      multi.deliverables.some((d) => d.purpose && d.purpose.includes('Beta Sync Worker')),
      'Expected Python docstring purpose extracted'
    );

    const updRes = await rpc('tools/call', {
      name: 'app_update_session',
      arguments: {
        conversationId: CONV_SINGLE,
        patch: { versionTag: 'v1.3.0', starred: true },
      },
    });
    assert.equal(updRes.structuredContent.digest.versionTag, 'v1.3.0');
    assert.equal(updRes.structuredContent.digest.starred, true);

    const exportRes = await rpc('tools/call', {
      name: 'export_project_changelog',
      arguments: {},
    });
    assert.ok(exportRes.content[0].text.includes('#### 需求与完成情况时间线'));
    assert.ok(exportRes.content[0].text.includes('#### 版本与文件迭代演进'));

    console.log('4. All verification checks passed!');
  } finally {
    child.kill('SIGTERM');
    fs.rmSync(TEMP_ROOT, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('Verification failed:', err);
  fs.rmSync(TEMP_ROOT, { recursive: true, force: true });
  process.exit(1);
});
