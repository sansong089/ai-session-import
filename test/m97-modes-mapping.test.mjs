// M97 测试：IR session.mode、src/modes.mjs 跨宿主映射规则、不进指纹与重点读写器往返
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { normalizeMode, workbuddyIrMode, targetModeFor } from '../src/modes.mjs';
import { makeSession, makeTurn, messageItem, sessionFingerprints, sessionCoreFingerprints } from '../src/ir.mjs';
import { makeCtx } from '../src/hosts.mjs';
import { getReader } from '../src/readers/index.mjs';
import { getWriter } from '../src/writers/index.mjs';

function tmpHome(name) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `ss-m97-${name}-`));
}

function ctxFor(home) {
  return makeCtx({
    home,
    platform: 'win32',
    appData: path.join(home, 'AppData', 'Roaming'),
    localAppData: path.join(home, 'AppData', 'Local'),
    documents: path.join(home, 'Documents'),
    env: {},
  });
}

function baseSession(overrides = {}) {
  return makeSession({
    id: 'm97-sess-1',
    variant: 'codex',
    title: '模式测试会话',
    cwd: 'D:/work/demo',
    createdAt: 1730000000000,
    updatedAt: 1730000010000,
    model: 'gpt-5',
    turns: [makeTurn('user', [messageItem('user', '你好', 1730000001000), messageItem('assistant', '收到', 1730000002000)], 1730000001000)],
    ...overrides,
  });
}

test('normalizeMode 与 workbuddyIrMode 归一正确', () => {
  assert.equal(normalizeMode(null), null);
  assert.equal(normalizeMode('   '), null);
  for (const raw of ['build', 'coding', 'code', 'craft', 'working', 'default', 'standard', 'normal', 'professional', 'Coding']) {
    assert.equal(normalizeMode(raw), 'build', raw);
  }
  for (const raw of ['plan', 'architect', 'planner']) {
    assert.equal(normalizeMode(raw), 'plan', raw);
  }
  for (const raw of ['ask', 'chat', 'question']) {
    assert.equal(normalizeMode(raw), 'ask', raw);
  }
  for (const raw of ['general', 'vibe', 'design', 'Design']) {
    assert.equal(normalizeMode(raw), 'general', raw);
  }
  assert.equal(normalizeMode('yolo'), 'yolo');
  assert.equal(normalizeMode('edit'), 'edit');
  assert.equal(normalizeMode('guarded'), 'guarded');
  assert.equal(normalizeMode('explore'), 'explore');

  assert.equal(workbuddyIrMode({ mode: 'craft', sourceMode: 'design' }), 'general');
  assert.equal(workbuddyIrMode({ mode: 'plan', sourceMode: 'plan' }), 'plan');
  assert.equal(workbuddyIrMode({ mode: null, sourceMode: null, welcomeMode: 'ask' }), 'ask');
  assert.equal(workbuddyIrMode({ mode: null, sourceMode: null }), null);
});

test('session.mode 绝不进入核心指纹或全量指纹', () => {
  const sNull = baseSession({ mode: null });
  const sBuild = baseSession({ mode: 'build' });
  const sPlan = baseSession({ mode: 'plan' });
  const sGen = baseSession({ mode: 'general' });

  assert.deepEqual(sessionFingerprints(sBuild), sessionFingerprints(sNull));
  assert.deepEqual(sessionFingerprints(sPlan), sessionFingerprints(sNull));
  assert.deepEqual(sessionFingerprints(sGen), sessionFingerprints(sNull));
  assert.deepEqual(sessionCoreFingerprints(sPlan), sessionCoreFingerprints(sGen));
});

test('targetModeFor 严格遵守各宿主合法枚举边界与无概念映射规则', () => {
  // qoder 只允许 coding | general
  assert.equal(targetModeFor('qoder-cn', baseSession({ mode: 'general' })), 'general');
  assert.equal(targetModeFor('qoder-intl', baseSession({ mode: 'plan' })), 'coding');
  assert.equal(targetModeFor('qoder-cn', baseSession({ mode: null })), 'coding');

  // workbuddy: 无模式且无原生 meta 必须保留 null；general 映射为 craft + design
  assert.deepEqual(targetModeFor('workbuddy-cn', baseSession({ mode: null })), {
    mode: null, sourceMode: null, expertId: null, sessionMetaSourceMode: null,
  });
  assert.deepEqual(targetModeFor('workbuddy-cn', baseSession({ mode: 'general' })), {
    mode: 'craft', sourceMode: 'design', expertId: null, sessionMetaSourceMode: 'design',
  });
  assert.deepEqual(targetModeFor('workbuddy-intl', baseSession({ mode: 'plan' })), {
    mode: 'plan', sourceMode: 'plan', expertId: null, sessionMetaSourceMode: 'plan',
  });
  assert.deepEqual(targetModeFor('workbuddy-cn', baseSession({ mode: 'yolo' })), {
    mode: 'craft', sourceMode: 'craft', expertId: null, sessionMetaSourceMode: 'craft',
  });
  assert.deepEqual(
    targetModeFor('workbuddy-cn', baseSession({ mode: 'expert', meta: { workbuddyMode: 'expert', workbuddySourceMode: 'working', workbuddyExpertId: 'exp-42' } })),
    { mode: 'expert', sourceMode: 'working', expertId: 'exp-42', sessionMetaSourceMode: 'working' },
  );

  // zcode ASAR enum: build | edit | plan | yolo | guarded
  assert.equal(targetModeFor('zcode', baseSession({ mode: 'yolo' })), 'yolo');
  assert.equal(targetModeFor('zcode', baseSession({ mode: 'edit' })), 'edit');
  assert.equal(targetModeFor('zcode', baseSession({ mode: 'guarded' })), 'guarded');
  assert.equal(targetModeFor('zcode', baseSession({ mode: 'plan' })), 'plan');
  assert.equal(targetModeFor('zcode', baseSession({ mode: 'general' })), 'build');
  assert.equal(targetModeFor('zcode', baseSession({ mode: null })), 'build');

  // opencode / mimo / kilo(db) / kilo(tasks) / roo / dsh / codebuddy-ide / codex
  assert.equal(targetModeFor('opencode', baseSession({ mode: 'plan' })), 'plan');
  assert.equal(targetModeFor('opencode', baseSession({ mode: 'ask' })), 'build');
  assert.equal(targetModeFor('opencode', baseSession({ mode: 'explore', meta: { agent: 'explore' } })), 'explore');
  assert.equal(targetModeFor('kilo', baseSession({ mode: 'plan' })), 'architect');
  assert.equal(targetModeFor('kilo', baseSession({ mode: 'general' })), 'ask');
  assert.equal(targetModeFor('roo', baseSession({ mode: null })), 'code');
  assert.equal(targetModeFor('dsh', baseSession({ mode: 'plan' })), 'plan');
  assert.equal(targetModeFor('dsh', baseSession({ mode: 'general' })), 'standard');
  assert.equal(targetModeFor('codebuddy-ide', baseSession({ mode: 'ask' })), 'ask');
  assert.equal(targetModeFor('codebuddy-ide', baseSession({ mode: 'general' })), 'craft');
  assert.equal(targetModeFor('codex', baseSession({ mode: 'plan' })), 'plan');
  assert.equal(targetModeFor('codex', baseSession({ mode: 'general' })), 'default');
});

test('WorkBuddy ↔ Qoder 往返：general ↔ design 无损且空模式行仍落 NULL', () => {
  const home = tmpHome('wb-qoder');
  const ctx = ctxFor(home);
  const workDir = path.join(home, 'repo');
  fs.mkdirSync(workDir, { recursive: true });

  // 初始化 workbuddy-cn 库与项目目录
  const wbRoot = path.join(home, '.workbuddy');
  fs.mkdirSync(path.join(wbRoot, 'projects'), { recursive: true });
  const wbDbFile = path.join(wbRoot, 'workbuddy.db');
  const wdb = new DatabaseSync(wbDbFile);
  wdb.exec(`CREATE TABLE sessions (
    id TEXT PRIMARY KEY, cwd TEXT, user_id TEXT, title TEXT, custom_title TEXT,
    status TEXT, created_at INTEGER, updated_at INTEGER, last_activity_at INTEGER,
    deleted_at INTEGER, is_playground INTEGER, transport TEXT, unread INTEGER,
    model TEXT, mode TEXT, source_mode TEXT, expert_id TEXT, thought_level TEXT
  )`);
  wdb.close();

  // 初始化 qoder-cn CLI 与注册表 main.sqlite（含 CHECK 约束）
  const qCli = path.join(home, '.qoder-cn', 'projects');
  const qAppDir = path.join(ctx.appData, 'com.qodercn.app.stable');
  fs.mkdirSync(qCli, { recursive: true });
  fs.mkdirSync(qAppDir, { recursive: true });
  const qDb = new DatabaseSync(path.join(qAppDir, 'main.sqlite'));
  qDb.exec(`CREATE TABLE workspaces (
    workspace_id TEXT PRIMARY KEY, workspace_path TEXT, name TEXT, root_paths_json TEXT,
    product_mode TEXT CHECK (product_mode IN ('coding','general')), created_at INTEGER, updated_at INTEGER, extra_json TEXT
  )`);
  qDb.exec(`CREATE TABLE chat_sessions (
    session_id TEXT PRIMARY KEY, workspace_id TEXT, title TEXT, cwd TEXT, model TEXT,
    session_kind TEXT, conversation_mode TEXT, product_mode TEXT NOT NULL DEFAULT 'coding' CHECK (product_mode IN ('coding','general')),
    execution_kind TEXT, permission_mode TEXT, created_at INTEGER, updated_at INTEGER, extra_json TEXT, deleted_at INTEGER
  )`);
  qDb.exec(`CREATE TABLE chat_session_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, message_id TEXT, role TEXT,
    sequence INTEGER, source TEXT, payload_schema_version INTEGER, payload_json TEXT,
    has_visible_content INTEGER, payload_bytes INTEGER, payload_hash TEXT, created_at INTEGER, updated_at INTEGER
  )`);
  qDb.exec('CREATE TABLE chat_session_history_revisions (session_id TEXT PRIMARY KEY, revision INTEGER)');
  qDb.close();

  const wbWriter = getWriter('workbuddy-cn');
  const wbReader = getReader('workbuddy-cn');
  const qWriter = getWriter('qoder-cn');
  const qReader = getReader('qoder-cn');

  // 1) mode=null 的普通会话写入 WorkBuddy：mode 与 source_mode 必须保持 NULL
  const rNull = wbWriter.write(ctx, { targetId: 'wb-null-1', mode: 'create', session: baseSession({ id: 'src-null', cwd: workDir, mode: null }) });
  assert.equal(rNull.ok, true);
  const chkDb1 = new DatabaseSync(wbDbFile);
  const nullRow = chkDb1.prepare('SELECT mode, source_mode FROM sessions WHERE id = ?').get('wb-null-1');
  chkDb1.close();
  assert.equal(nullRow.mode, null);
  assert.equal(nullRow.source_mode, null);

  // 2) Qoder 'general' 写入 WorkBuddy → 落成 mode='craft', source_mode='design' → 读回 IR mode='general'
  const rGen = wbWriter.write(ctx, { targetId: 'wb-gen-1', mode: 'create', session: baseSession({ id: 'src-gen', variant: 'qoder-cn', cwd: workDir, mode: 'general' }) });
  assert.equal(rGen.ok, true);
  const chkDb2 = new DatabaseSync(wbDbFile);
  const genRow = chkDb2.prepare('SELECT mode, source_mode FROM sessions WHERE id = ?').get('wb-gen-1');
  chkDb2.close();
  assert.equal(genRow.mode, 'craft');
  assert.equal(genRow.source_mode, 'design');

  const backFromWb = wbReader.read(ctx, 'wb-gen-1');
  assert.equal(backFromWb?.mode, 'general');

  // 3) WorkBuddy 'general' 写入 Qoder → 过 CHECK 约束写入 product_mode='general' → 读回 IR mode='general'
  const rQ = qWriter.write(ctx, { targetId: 'q-gen-1', mode: 'create', session: backFromWb });
  assert.equal(rQ.ok, true);
  assert.equal(qReader.read(ctx, 'q-gen-1')?.mode, 'general');

  // 4) WorkBuddy 'plan' 写入 Qoder → 不在 Qoder 枚举中，降级映射为 'coding'
  const rQPlan = qWriter.write(ctx, { targetId: 'q-plan-1', mode: 'create', session: baseSession({ cwd: workDir, mode: 'plan' }) });
  assert.equal(rQPlan.ok, true);
  const qPlanRead = qReader.read(ctx, 'q-plan-1');
  assert.equal(qPlanRead?.mode, 'build');
  assert.equal(qPlanRead?.meta?.productMode, 'coding');
});

test('ZCode / OpenCode / Kilo / DSH 写入与回读保持或合理映射 mode', () => {
  const home = tmpHome('multi-modes');
  const ctx = ctxFor(home);
  const workDir = path.join(home, 'app');
  fs.mkdirSync(workDir, { recursive: true });

  // ZCode: cli db + tasks-index
  const zCli = path.join(home, '.zcode', 'cli', 'db', 'db.sqlite');
  const zIdx = path.join(home, '.zcode', 'v2', 'tasks-index.sqlite');
  fs.mkdirSync(path.dirname(zCli), { recursive: true });
  fs.mkdirSync(path.dirname(zIdx), { recursive: true });
  const zc = new DatabaseSync(zCli);
  zc.exec('CREATE TABLE session (id TEXT PRIMARY KEY, project_id TEXT, workspace_id TEXT, parent_id TEXT, slug TEXT, directory TEXT, path TEXT, title TEXT, version TEXT, permission TEXT, time_created INTEGER, time_updated INTEGER, task_type TEXT, title_source TEXT)');
  zc.exec('CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT, sequence INTEGER)');
  zc.exec('CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT, sequence INTEGER)');
  zc.exec('CREATE TABLE session_entry (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, time_created INTEGER, time_updated INTEGER, data TEXT)');
  zc.close();
  const zi = new DatabaseSync(zIdx);
  zi.exec('CREATE TABLE hosts (host_id TEXT PRIMARY KEY, kind TEXT)');
  zi.exec("INSERT INTO hosts VALUES ('local', 'local')");
  zi.exec('CREATE TABLE projects (project_id TEXT PRIMARY KEY, name TEXT, name_overridden INTEGER, position INTEGER, pinned INTEGER, deleted INTEGER, root_path TEXT, host_id TEXT, created_at INTEGER, updated_at INTEGER)');
  zi.exec('CREATE TABLE project_roots (project_id TEXT, root_path TEXT, position INTEGER, is_primary INTEGER, PRIMARY KEY (project_id, root_path))');
  zi.exec(`CREATE TABLE tasks (
    workspace_key TEXT, task_id TEXT, workspace_path TEXT, workspace_identity TEXT, title TEXT, cli_title TEXT,
    task_status TEXT, provider TEXT, mode TEXT CHECK (mode IN ('build','edit','plan','yolo','guarded')), model TEXT,
    migration_source TEXT, forked_from_task_id TEXT, created_at INTEGER, updated_at INTEGER, pinned INTEGER, archived INTEGER,
    deleted INTEGER, title_overridden INTEGER, meta_json TEXT, searchable_text TEXT, host_id TEXT, root_path TEXT, project_id TEXT,
    cli_created_at INTEGER, cli_updated_at INTEGER, cli_deleted INTEGER, PRIMARY KEY (workspace_key, task_id)
  )`);
  zi.close();

  const zWriter = getWriter('zcode');
  const zReader = getReader('zcode');
  const rz1 = zWriter.write(ctx, { targetId: 'zc-yolo', mode: 'create', session: baseSession({ cwd: workDir, mode: 'yolo' }) });
  const rz2 = zWriter.write(ctx, { targetId: 'zc-gen', mode: 'create', session: baseSession({ cwd: workDir, mode: 'general' }) });
  assert.equal(rz1.ok, true, JSON.stringify(rz1));
  assert.equal(rz2.ok, true, JSON.stringify(rz2));
  assert.equal(zReader.read(ctx, 'zc-yolo')?.mode, 'yolo');
  assert.equal(zReader.read(ctx, 'zc-gen')?.mode, 'build');

  // OpenCode v2
  const ocDb = path.join(ctx.xdgData, 'opencode', 'opencode.db');
  fs.mkdirSync(path.dirname(ocDb), { recursive: true });
  const ocdb = new DatabaseSync(ocDb);
  ocdb.exec('CREATE TABLE project (id TEXT PRIMARY KEY, worktree TEXT, vcs TEXT, name TEXT, time_created INTEGER, time_updated INTEGER)');
  ocdb.exec('CREATE TABLE session_v2 (id TEXT PRIMARY KEY, project_id TEXT, parent_id TEXT, slug TEXT, directory TEXT, path TEXT, title TEXT, version TEXT, metadata TEXT, agent TEXT, model TEXT, time_created INTEGER, time_updated INTEGER, time_archived INTEGER)');
  ocdb.exec('CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, time_updated INTEGER, data TEXT)');
  ocdb.exec('CREATE TABLE event_sequence (aggregate_id TEXT PRIMARY KEY, seq INTEGER)');
  ocdb.close();

  const ocWriter = getWriter('opencode');
  const ocReader = getReader('opencode');
  assert.equal(ocWriter.write(ctx, { targetId: 'oc-plan', mode: 'create', session: baseSession({ cwd: workDir, mode: 'plan' }) }).ok, true);
  assert.equal(ocWriter.write(ctx, { targetId: 'oc-cust', mode: 'create', session: baseSession({ cwd: workDir, mode: 'explore' }) }).ok, true);
  assert.equal(ocReader.read(ctx, 'oc-plan')?.mode, 'plan');
  assert.equal(ocReader.read(ctx, 'oc-cust')?.mode, 'explore');

  // Kilo legacy tasks (mode -> architect/ask/code)
  const kiloGs = path.join(ctx.appData, 'Code', 'User', 'globalStorage');
  const kiloTasks = path.join(kiloGs, 'kilocode.kilo-code', 'tasks');
  fs.mkdirSync(kiloTasks, { recursive: true });
  const kdb = new DatabaseSync(path.join(kiloGs, 'state.vscdb'));
  kdb.exec('CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value TEXT)');
  kdb.close();
  const kiloWriter = getWriter('kilo');
  const kiloReader = getReader('kilo');
  const rkPlan = kiloWriter.write(ctx, { targetId: 'kilo-plan', mode: 'create', session: baseSession({ cwd: workDir, mode: 'plan' }) });
  assert.equal(rkPlan.ok, true, JSON.stringify(rkPlan));
  const kiloTaskMeta = JSON.parse(fs.readFileSync(path.join(kiloTasks, 'kilo-plan', 'task_metadata.json'), 'utf8'));
  assert.equal(kiloTaskMeta.mode, 'architect');
  const kiloBack = kiloReader.read(ctx, 'kilo-plan');
  assert.equal(kiloBack?.mode, 'plan');
  assert.equal(kiloBack?.meta?.kiloMode, 'architect');

  // DSH
  const dshRoot = path.join(home, '.dsh', 'sessions');
  fs.mkdirSync(dshRoot, { recursive: true });
  const dshWriter = getWriter('dsh');
  const dshReader = getReader('dsh');
  assert.equal(dshWriter.write(ctx, { targetId: 'dsh-plan', mode: 'create', session: baseSession({ cwd: workDir, mode: 'plan' }) }).ok, true);
  assert.equal(dshReader.read(ctx, 'dsh-plan')?.mode, 'plan');
});

test('Codex reader 从 turn_context.collaboration_mode 读 mode 并统一从 state DB 覆写 provider', () => {
  const home = tmpHome('codex-read');
  const ctx = ctxFor(home);
  const dayDir = path.join(home, '.codex', 'sessions', '2026', '12', '01');
  fs.mkdirSync(dayDir, { recursive: true });
  const tid = '019a0000-0000-7000-8000-000000000001';
  const rollout = path.join(dayDir, `rollout-2026-12-01T00-00-00-${tid}.jsonl`);
  fs.writeFileSync(rollout, [
    JSON.stringify({ timestamp: '2026-12-01T00:00:00.000Z', type: 'session_meta', payload: { id: tid, cwd: 'D:/work/demo', originator: 'codex_vscode', source: 'vscode', model_provider: 'custom' } }),
    JSON.stringify({ timestamp: '2026-12-01T00:00:01.000Z', type: 'turn_context', payload: { model: 'gpt-5', collaboration_mode: { mode: 'plan' } } }),
    JSON.stringify({ timestamp: '2026-12-01T00:00:02.000Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '做个计划' }] } }),
    JSON.stringify({ timestamp: '2026-12-01T00:00:03.000Z', type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '好的' }] } }),
  ].join('\n') + '\n');

  const sdb = new DatabaseSync(path.join(home, '.codex', 'state_5.sqlite'));
  sdb.exec('CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT, title TEXT, name TEXT, creator_user_id TEXT, creator_account_id TEXT, model_provider TEXT)');
  sdb.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?)').run(tid, rollout, 'DB标题', null, 'u1', 'a1', 'openai');
  sdb.close();

  const cr = getReader('codex');
  const listed = cr.list(ctx).find((x) => x.id === tid);
  assert.equal(listed?.mode, 'plan');
  assert.equal(listed?.provider, 'openai', 'DB threads.model_provider 应优先于 rollout 头行');

  const full = cr.read(ctx, tid);
  assert.equal(full?.mode, 'plan');
  assert.equal(full?.meta?.modelProvider, 'openai');
  assert.equal(full?.meta?.originator, 'codex_vscode');
  assert.equal(full?.meta?.threadSource, 'vscode');
});
