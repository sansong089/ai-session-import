// M98 测试：独立 Provider 维度（PROVIDER_MODEL / providers / import --provider / switch-provider）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { ALL_VARIANTS, makeCtx } from '../src/hosts.mjs';
import { PROVIDER_MODEL, PROVIDER_PARTITION, parseCodexConfigToml, currentProvider, configuredProviders, describeProviders } from '../src/providers.mjs';
import { planSwitchProvider, executeSwitchProvider } from '../src/switch.mjs';
import { listSessions, readSession } from '../src/readers/index.mjs';
import { getWriter } from '../src/writers/index.mjs';
import { sandboxEnv } from './matrix-home.mjs';

const BIN = path.join(import.meta.dirname, '..', 'bin', 'ai-session-import.mjs');

function tmpHome(name) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `ss-m98-${name}-`));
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

function cli(home, args) {
  const env = sandboxEnv(home, { SESSION_SYNC_LOCK_DIR: path.join(home, 'locks') });
  const r = spawnSync(process.execPath, [BIN, ...args], { env, encoding: 'utf8' });
  return { code: r.status, out: String(r.stdout ?? ''), err: String(r.stderr ?? '') };
}

function createThreadsDb(dbFile, rows = []) {
  fs.mkdirSync(path.dirname(dbFile), { recursive: true });
  const db = new DatabaseSync(dbFile);
  db.exec(`CREATE TABLE threads (
    id TEXT PRIMARY KEY,
    rollout_path TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    source TEXT NOT NULL DEFAULT 'vscode',
    model_provider TEXT NOT NULL DEFAULT 'custom',
    cwd TEXT NOT NULL,
    title TEXT NOT NULL,
    sandbox_policy TEXT NOT NULL DEFAULT '{}',
    approval_mode TEXT NOT NULL DEFAULT 'on-request',
    tokens_used INTEGER NOT NULL DEFAULT 0,
    has_user_event INTEGER NOT NULL DEFAULT 0,
    archived INTEGER NOT NULL DEFAULT 0,
    cli_version TEXT NOT NULL DEFAULT '',
    first_user_message TEXT NOT NULL DEFAULT '',
    created_at_ms INTEGER,
    updated_at_ms INTEGER,
    preview TEXT NOT NULL DEFAULT '',
    recency_at INTEGER NOT NULL DEFAULT 0,
    recency_at_ms INTEGER NOT NULL DEFAULT 0,
    history_mode TEXT NOT NULL DEFAULT 'legacy',
    name TEXT,
    project_id TEXT,
    originator TEXT,
    thread_source TEXT,
    creator_user_id TEXT,
    creator_account_id TEXT
  )`);
  const ins = db.prepare(`INSERT INTO threads
    (id, rollout_path, created_at, updated_at, source, model_provider, cwd, title, creator_user_id, creator_account_id)
    VALUES (?, ?, ?, ?, 'vscode', ?, ?, ?, ?, ?)`);
  for (const r of rows) {
    ins.run(r.id, r.rollout, 1730000000, 1730000010, r.provider, r.cwd || 'D:/work/demo', r.title || '会话', r.userId ?? null, r.accountId ?? null);
  }
  db.close();
}

function writeRollout(file, { id, cwd = 'D:/work/demo', provider = 'custom', text = '你好', provenance = null, zst = false }) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const lines = [
    { timestamp: '2026-12-01T00:00:00.000Z', type: 'session_meta', payload: { id, session_id: id, cwd, originator: 'codex_cli_rs', source: 'cli', model_provider: provider } },
    { timestamp: '2026-12-01T00:00:01.000Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } },
    { timestamp: '2026-12-01T00:00:02.000Z', type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '收到' }] } },
  ];
  if (provenance) {
    lines.push({ timestamp: '2026-12-01T00:00:03.000Z', type: 'session-sync-provenance', 'session-sync': provenance });
  }
  const body = lines.map((l) => JSON.stringify(l)).join('\n') + '\n';
  fs.writeFileSync(file, zst ? zlib.zstdCompressSync(Buffer.from(body, 'utf8')) : body, zst ? undefined : 'utf8');
}

function writeClaudeSource(home, id, cwd) {
  const f = path.join(home, '.claude', 'projects', 'p', `${id}.jsonl`);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, [
    JSON.stringify({ parentUuid: null, type: 'user', sessionId: id, cwd, uuid: `${id}-u`, timestamp: '2026-12-02T00:00:01.000Z', message: { role: 'user', content: [{ type: 'text', text: '来自 claude 的问题' }] } }),
    JSON.stringify({ parentUuid: `${id}-u`, type: 'assistant', sessionId: id, cwd, uuid: `${id}-a`, timestamp: '2026-12-02T00:00:02.000Z', message: { role: 'assistant', model: 'm', content: [{ type: 'text', text: '回答' }] } }),
  ].join('\n') + '\n', 'utf8');
}

test('PROVIDER_MODEL 覆盖全部 21 变体且分类明确', () => {
  assert.deepEqual(Object.keys(PROVIDER_MODEL).sort(), [...ALL_VARIANTS].sort());
  assert.equal(PROVIDER_MODEL.codex.kind, PROVIDER_PARTITION);
  assert.equal(PROVIDER_MODEL.zcode.kind, 'fixed');
  assert.equal(PROVIDER_MODEL.zcode.provider, 'glm');
  assert.equal(PROVIDER_MODEL.minimax.kind, 'fixed');
  assert.equal(PROVIDER_MODEL.minimax.provider, 'pi-agent');
  for (const v of ALL_VARIANTS) {
    if (v !== 'codex' && v !== 'zcode' && v !== 'minimax') {
      assert.equal(PROVIDER_MODEL[v].kind, 'none', v);
    }
  }
});

test('config.toml 解析优先级与 import --provider 写侧取值（--provider > config.toml > custom 兜底）', () => {
  const parsed = parseCodexConfigToml([
    '# model_provider = "commented"',
    'model_provider = "custom"',
    '',
    '[model_providers.custom]',
    'base_url = "https://example.invalid"',
    'api_key = "sk-should-never-appear"',
    '[model_providers.azure]',
    'name = "Azure"',
  ].join('\n'));
  assert.equal(parsed.modelProvider, 'custom');
  assert.deepEqual(parsed.sections, ['custom', 'azure']);

  // 1) 无 config.toml：currentProvider 返回 null，import 兜底写 'custom'
  const home1 = tmpHome('no-toml');
  const workDir1 = path.join(home1, 'repo');
  fs.mkdirSync(workDir1, { recursive: true });
  writeClaudeSource(home1, 'src-c1', workDir1);
  createThreadsDb(path.join(home1, '.codex', 'state_5.sqlite'));
  assert.equal(currentProvider('codex', ctxFor(home1)), null);
  assert.deepEqual(configuredProviders('codex', ctxFor(home1)), []);

  const imp1 = JSON.parse(cli(home1, ['import', '--from', 'claude', '--into', 'codex', '--id', 'src-c1', '--apply', '--json']).out);
  assert.equal(imp1.ok, true);
  const sdb1 = new DatabaseSync(path.join(home1, '.codex', 'state_5.sqlite'));
  const r1 = sdb1.prepare('SELECT model_provider FROM threads WHERE id = ?').get(imp1.results[0].targetId);
  sdb1.close();
  assert.equal(r1.model_provider, 'custom');

  // 2) 有 config.toml 但未设顶层 model_provider → 按 Codex CLI 默认值取 'openai'
  const home2 = tmpHome('toml-default');
  const workDir2 = path.join(home2, 'repo');
  fs.mkdirSync(workDir2, { recursive: true });
  fs.mkdirSync(path.join(home2, '.codex'), { recursive: true });
  fs.writeFileSync(path.join(home2, '.codex', 'config.toml'), '[model_providers.custom]\nbase_url="x"\n', 'utf8');
  writeClaudeSource(home2, 'src-c2', workDir2);
  createThreadsDb(path.join(home2, '.codex', 'state_5.sqlite'));
  assert.equal(currentProvider('codex', ctxFor(home2))?.id, 'openai');
  assert.deepEqual(configuredProviders('codex', ctxFor(home2)), ['openai', 'custom']);

  const imp2 = JSON.parse(cli(home2, ['import', '--from', 'claude', '--into', 'codex', '--id', 'src-c2', '--apply', '--json']).out);
  assert.equal(imp2.ok, true);
  const sdb2 = new DatabaseSync(path.join(home2, '.codex', 'state_5.sqlite'));
  const r2 = sdb2.prepare('SELECT model_provider FROM threads WHERE id = ?').get(imp2.results[0].targetId);
  sdb2.close();
  assert.equal(r2.model_provider, 'openai');

  // 3) config.toml 写了 'openai'，但命令行显式给了 --provider custom → --provider 胜出
  const home3 = tmpHome('cli-provider');
  const workDir3 = path.join(home3, 'repo');
  fs.mkdirSync(workDir3, { recursive: true });
  fs.mkdirSync(path.join(home3, '.codex'), { recursive: true });
  fs.writeFileSync(path.join(home3, '.codex', 'config.toml'), 'model_provider = "openai"\n[model_providers.custom]\n', 'utf8');
  writeClaudeSource(home3, 'src-c3', workDir3);
  createThreadsDb(path.join(home3, '.codex', 'state_5.sqlite'));
  const imp3 = JSON.parse(cli(home3, ['import', '--from', 'claude', '--into', 'codex', '--id', 'src-c3', '--provider', 'custom', '--apply', '--json']).out);
  assert.equal(imp3.ok, true);
  const ctx3 = ctxFor(home3);
  const listed3 = listSessions('codex', ctx3).sessions.find((s) => s.id === imp3.results[0].targetId);
  assert.equal(listed3?.provider, 'custom');
  assert.equal(readSession('codex', ctx3, imp3.results[0].targetId).session?.meta?.modelProvider, 'custom');
});

test('providers 命令报告 codex 分布并正确标注 fixed / none', () => {
  const home = tmpHome('providers-cmd');
  fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
  fs.writeFileSync(path.join(home, '.codex', 'config.toml'), 'model_provider = "custom"\nsecret_hint = "no"\n[model_providers.custom]\napi_key = "TOPSECRET"\n[model_providers.relay]\n', 'utf8');
  const r1 = path.join(home, '.codex', 'sessions', '2026', '12', '01', 'rollout-1-019a0000-0000-7000-8000-000000000101.jsonl');
  const r2 = path.join(home, '.codex', 'sessions', '2026', '12', '01', 'rollout-2-019a0000-0000-7000-8000-000000000102.jsonl');
  writeRollout(r1, { id: '019a0000-0000-7000-8000-000000000101', provider: 'custom' });
  writeRollout(r2, { id: '019a0000-0000-7000-8000-000000000102', provider: 'openai' });
  createThreadsDb(path.join(home, '.codex', 'state_5.sqlite'), [
    { id: '019a0000-0000-7000-8000-000000000101', rollout: r1, provider: 'custom' },
    { id: '019a0000-0000-7000-8000-000000000102', rollout: r2, provider: 'openai' },
  ]);

  const res = cli(home, ['providers', '--into', 'codex,zcode,minimax,claude', '--json']);
  assert.equal(res.code, 0, res.out + res.err);
  assert.ok(!res.out.includes('TOPSECRET'), '不得泄漏 config.toml 内的凭据');
  const j = JSON.parse(res.out);
  assert.equal(j.ok, true);
  const codexInfo = j.variants.find((v) => v.variant === 'codex');
  assert.equal(codexInfo.providerModel, 'partition');
  assert.equal(codexInfo.current.id, 'custom');
  assert.deepEqual(codexInfo.configured, ['openai', 'custom', 'relay']);
  assert.equal(codexInfo.providers.find((p) => p.id === 'custom')?.threads, 1);
  assert.equal(codexInfo.providers.find((p) => p.id === 'custom')?.isCurrent, true);
  assert.equal(codexInfo.providers.find((p) => p.id === 'openai')?.threads, 1);
  assert.equal(codexInfo.providers.find((p) => p.id === 'relay')?.threads, 0);

  assert.equal(j.variants.find((v) => v.variant === 'zcode')?.providerModel, 'fixed');
  assert.equal(j.variants.find((v) => v.variant === 'minimax')?.providerModel, 'fixed');
  assert.equal(j.variants.find((v) => v.variant === 'claude')?.providerModel, 'none');
});

test('switch-provider 安全边界：干跑零改动、--only-imported 拦截原生、缺行拒绝、--apply 仅改 DB 并保持 rollout(.zst) 零字节改动且与账号正交', () => {
  const home = tmpHome('switch-provider');
  const ctx = ctxFor(home);
  fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
  fs.writeFileSync(path.join(home, '.codex', 'config.toml'), 'model_provider = "openai"\n[model_providers.custom]\n', 'utf8');

  const idNative = '019a0000-0000-7000-8000-000000000201';
  const idImportedZst = '019a0000-0000-7000-8000-000000000202';
  const idNoRow = '019a0000-0000-7000-8000-000000000203';

  const fileNative = path.join(home, '.codex', 'sessions', '2026', '12', '01', `rollout-2026-12-01T00-00-00-${idNative}.jsonl`);
  const fileZst = path.join(home, '.codex', 'sessions', '2026', '12', '01', `rollout-2026-12-01T00-00-01-${idImportedZst}.jsonl.zst`);
  const fileNoRow = path.join(home, '.codex', 'sessions', '2026', '12', '01', `rollout-2026-12-01T00-00-02-${idNoRow}.jsonl`);

  writeRollout(fileNative, { id: idNative, provider: 'custom' });
  writeRollout(fileZst, { id: idImportedZst, provider: 'custom', provenance: { origin: { variant: 'claude', sessionId: 'c1' }, chain: [] }, zst: true });
  writeRollout(fileNoRow, { id: idNoRow, provider: 'custom' });

  const dbFile = path.join(home, '.codex', 'state_5.sqlite');
  createThreadsDb(dbFile, [
    { id: idNative, rollout: fileNative, provider: 'custom', userId: 'user-keep', accountId: 'acct-keep' },
    { id: idImportedZst, rollout: fileZst, provider: 'custom', userId: 'user-zst', accountId: 'acct-zst' },
  ]);

  const rawNativeBefore = fs.readFileSync(fileNative);
  const rawZstBefore = fs.readFileSync(fileZst);
  const rawNoRowBefore = fs.readFileSync(fileNoRow);

  // 1) 多变体与不支持变体拒绝
  const pCross = planSwitchProvider(ctx, { variants: ['codex', 'zcode'], ids: [idNative], provider: 'openai' });
  assert.match(pCross.fatal, /cross-app-refused/);
  for (const badVariant of ['zcode', 'minimax', 'workbuddy-cn', 'claude']) {
    const pBad = planSwitchProvider(ctx, { variant: badVariant, ids: ['x'], provider: 'openai' });
    assert.match(pBad.fatal, /switch-unsupported/, badVariant);
  }

  // 2) dry-run 默认不动盘、不落备份
  const dry = cli(home, ['switch-provider', '--into', 'codex', '--id', idImportedZst, '--provider', 'openai', '--json']);
  assert.equal(dry.code, 0, dry.out);
  const backupDir = path.join(home, '.session-sync', 'backups', 'codex');
  assert.equal(fs.existsSync(backupDir), false, 'dry-run 不得写备份');
  const sdbCheck = new DatabaseSync(dbFile);
  assert.equal(sdbCheck.prepare('SELECT model_provider FROM threads WHERE id = ?').get(idImportedZst).model_provider, 'custom');
  sdbCheck.close();

  // 3) --only-imported 拒绝原生行
  const ref = cli(home, ['switch-provider', '--into', 'codex', '--id', idNative, '--provider', 'openai', '--only-imported', '--apply', '--json']);
  assert.equal(ref.code, 2);
  assert.match(JSON.parse(ref.out).results[0].error, /not-imported-row/);

  // 4) 缺少 threads 挂载行时拒绝为 mount-row-absent 且不动 rollout
  const noRowRes = cli(home, ['switch-provider', '--into', 'codex', '--id', idNoRow, '--provider', 'openai', '--apply', '--json']);
  assert.equal(noRowRes.code, 2);
  assert.match(JSON.parse(noRowRes.out).results[0].error, /mount-row-absent/);
  assert.equal(Buffer.compare(fs.readFileSync(fileNoRow), rawNoRowBefore), 0);

  // 5) --apply 成功切换导入压缩会话(.jsonl.zst)与原生会话，写 switch-provider-*.json 备份，不改 rollout，不动 creator_*
  const okZst = cli(home, ['switch-provider', '--into', 'codex', '--id', idImportedZst, '--provider', 'openai', '--only-imported', '--apply', '--json']);
  assert.equal(okZst.code, 0, okZst.out + okZst.err);
  const jZst = JSON.parse(okZst.out);
  assert.equal(jZst.results[0].ok, true);
  assert.equal(jZst.results[0].verify.ok, true);
  assert.equal(jZst.results[0].verify.readBack, 'openai');
  assert.match(path.basename(jZst.results[0].backup), /^switch-provider-/);
  const snap = JSON.parse(fs.readFileSync(jZst.results[0].backup, 'utf8'));
  assert.equal(snap.before.model_provider, 'custom');

  const okNat = cli(home, ['switch-provider', '--into', 'codex', '--id', idNative, '--provider', 'openai', '--apply', '--json']);
  assert.equal(okNat.code, 0, okNat.out + okNat.err);

  assert.equal(Buffer.compare(fs.readFileSync(fileNative), rawNativeBefore), 0, 'native .jsonl 正文必须零字节改动');
  assert.equal(Buffer.compare(fs.readFileSync(fileZst), rawZstBefore), 0, 'compressed .jsonl.zst 正文必须零字节改动');

  // creator_user_id / creator_account_id 完全保留（正交）
  const sdbAfter = new DatabaseSync(dbFile);
  const rowNat = sdbAfter.prepare('SELECT model_provider, creator_user_id, creator_account_id FROM threads WHERE id = ?').get(idNative);
  const rowZst = sdbAfter.prepare('SELECT model_provider, creator_user_id, creator_account_id FROM threads WHERE id = ?').get(idImportedZst);
  sdbAfter.close();
  assert.equal(rowNat.model_provider, 'openai');
  assert.equal(rowNat.creator_user_id, 'user-keep');
  assert.equal(rowNat.creator_account_id, 'acct-keep');
  assert.equal(rowZst.model_provider, 'openai');
  assert.equal(rowZst.creator_user_id, 'user-zst');
  assert.equal(rowZst.creator_account_id, 'acct-zst');

  // 6) 已在目标 provider 时重跑 → already + 退出码 3 (NOOP)
  const noop = cli(home, ['switch-provider', '--into', 'codex', '--id', idImportedZst, '--provider', 'openai', '--apply', '--json']);
  assert.equal(noop.code, 3);
  assert.equal(JSON.parse(noop.out).results[0].action, 'already');
});
