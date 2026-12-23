// doubao 外部写入复勘（只读）：
//   node test/real-host/doubao-import-channel.mjs
//
// 豆包本地写入仍然不可写（见 agent-storage.md §22 V7，doubao-q3.mjs 三处 oracle 全阴），
// 但它自带一条官方「AI 产品数据迁移 / 从其他 AI 应用导入」通道：
//   原生扫描本机来源产品（Claude Code / Codex / Trae Work）→ 上传 → 云端会话。
// 本脚本不写盘、不触发导入、不操作 GUI，只核对客户端产物、日志与本地来源产品数据是否在场，
// 用来支撑 §22 V7 / V9 与待证清单里的 doubao 待证项。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { readLevelDb } from '../../src/leveldb.mjs';

const LOCAL = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
const appDir = path.join(LOCAL, 'Doubao', 'Application', 'app');
const userData = path.join(LOCAL, 'Doubao', 'User Data');
const profile = 'Default';
const home = os.homedir();
const out = { appDir, userData, checks: {} };

if (!fs.existsSync(appDir)) {
  console.log(JSON.stringify({ ...out, skipped: 'doubao not installed under LOCALAPPDATA' }, null, 2));
  process.exit(0);
}

const read = (p) => fs.readFileSync(p, 'utf8');
const exists = (p) => fs.existsSync(p);

// ---------- 1) 客户端 web 产物：导入接口、枚举、原生 bridge ----------
const aiViews = path.join(appDir, 'local_webcontents', 'extensions', 'ai-views');
const sidePanel = path.join(aiViews, 'static', 'js', 'side_panel.js');
const assetImport = path.join(aiViews, 'static', 'js', 'async', 's2-asset-import.js');
const nativeService = path.join(aiViews, 'static', 'js', 'async', '33839.js');

const bundle = { files: {}, endpoints: [], enums: {}, bridge: {} };
for (const [name, p] of [['side_panel', sidePanel], ['s2-asset-import', assetImport], ['asset-import-service', nativeService]]) {
  bundle.files[name] = exists(p) ? { bytes: fs.statSync(p).size } : 'absent';
}
if (exists(sidePanel) || exists(assetImport)) {
  const texts = [sidePanel, assetImport, nativeService].filter(exists).map((p) => read(p)).join('\n');
  const eps = new Set();
  for (const m of texts.matchAll(/\/alice\/office\/asset\/import\/[a-zA-Z0-9_/]+/g)) eps.add(m[0]);
  bundle.endpoints = [...eps].sort();
  bundle.bridge = {
    assetMigrationRef: /window\.neotix\.aiAssetMigration|neotix\.aiAssetMigration/.test(texts),
    startAssetScan: texts.includes('startAssetScan'),
    uploadAssets: texts.includes('uploadAssets'),
    setAutoMigrationEnabled: texts.includes('setAutoMigrationEnabled'),
    entryList: texts.includes('AGWListImportEntries'),
    startImport: texts.includes('AGWStartImport'),
  };
}
if (exists(assetImport)) {
  const text = read(assetImport);
  const head = text.slice(0, 2500);
  const enums = { assetTypes: {}, syncTypes: {}, taskStates: {}, sourceModes: {}, sourceProducts: {} };
  for (const m of head.matchAll(/\[[a-z]\.([A-Z_]+)=(\d+)\]="([A-Z_]+)"/g)) {
    const [, name, num] = m;
    const n = Number(num);
    if (/^(SKILL|MCP|INSTRUCTION|MEMORY|PROJECT|SESSION)$/.test(name)) enums.assetTypes[name] = n;
    else if (/^(FULL|INCREMENTAL)$/.test(name)) enums.syncTypes[name] = n;
    else if (/^(WAITING_UPLOAD|RUNNING|SUCCEEDED|PARTIAL_FAILED|FAILED)$/.test(name)) enums.taskStates[name] = n;
    else if (/^(LOCAL|CLOUD)$/.test(name)) enums.sourceModes[name] = n;
    else if (/^(AIME|MIRA|IDA|COZE|TRAE_WORK|CLAUDE_CODE|CODEX|CLAUDE_COWORK|WORKBUDDY|QWEN)$/.test(name)) enums.sourceProducts[name] = n;
  }
  bundle.enums = enums;
}
out.checks.bundle = bundle;

// ---------- 2) 原生二进制：bridge 白名单 + 本地 provider + 自动同步 ----------
const dll = path.join(appDir, 'Doubao.dll');
const binaryNeedles = [
  'neotix::ai::assetMigration::startAssetScan',
  'neotix::ai::assetMigration::uploadAssets',
  'neotix::ai::assetMigration::setAutoMigrationEnabled',
  'agent_asset_migration\\apps\\claude_code',
  'agent_asset_migration\\apps\\codex',
  'agent_asset_migration\\apps\\trae_work',
  'Applied server auto sync config',
  'Auto scan completed',
  'Auto upload was not started',
  'saman_agent_asset_migration_config',
];
const binary = {};
if (exists(dll)) {
  const st = fs.statSync(dll);
  const fd = fs.openSync(dll, 'r');
  const CH = 16 * 1024 * 1024;
  const buf = Buffer.allocUnsafe(CH + 4096);
  const counts = Object.fromEntries(binaryNeedles.map((n) => [n, 0]));
  let pos = 0;
  let carry = Buffer.alloc(0);
  while (pos < st.size) {
    const n = fs.readSync(fd, buf, 0, CH, pos);
    if (!n) break;
    const data = Buffer.concat([carry, buf.subarray(0, n)]);
    for (const needle of binaryNeedles) {
      let i = data.indexOf(needle);
      while (i >= 0) {
        counts[needle]++;
        i = data.indexOf(needle, i + 1);
      }
    }
    pos += n;
    carry = data.subarray(Math.max(0, data.length - 4096));
  }
  fs.closeSync(fd);
  binary.dll = path.basename(dll);
  binary.dllBytes = st.size;
  binary.hits = counts;
  binary.present = binaryNeedles.filter((n) => counts[n] > 0);
} else {
  binary.dll = 'absent';
}
out.checks.binary = binary;

// ---------- 3) 宿主日志：AgentAssetMigration 活动 ----------
const logDir = path.join(userData, 'sdk_storage', 'log');
const logCheck = { dir: logDir, files: 0, events: [] };
if (exists(logDir)) {
  const files = fs
    .readdirSync(logDir)
    .filter((f) => /^saman_.*\.log$/.test(f))
    .map((f) => path.join(logDir, f))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  logCheck.files = files.length;
  for (const f of files) {
    if (logCheck.events.length >= 20) break;
    const lines = read(f).split('\n');
    for (const l of lines) {
      if (!/AgentAssetMigration/.test(l) || l.includes('[cloud_config] OnComplete:')) continue;
      const msg = l.replace(/^.*\[AgentAssetMigration\]\s*/, '').trim();
      const at = (l.match(/:(\d{4})\/(\d{6})\./) || []).slice(1).join('/');
      logCheck.events.push({ file: path.basename(f), at, msg: msg.slice(0, 180) });
      if (logCheck.events.length >= 20) break;
    }
  }
  logCheck.hasAutoSyncConfigApplied = logCheck.events.some((e) => /Applied server auto sync config/.test(e.msg));
  logCheck.hasAutoScanOrUpload = logCheck.events.some((e) => /Auto scan|Upload succeeded|Auto upload/.test(e.msg));
}
out.checks.logs = logCheck;

// ---------- 4) 本机来源产品数据（native provider 可扫描到的） ----------
const countFiles = (dir, re, maxDepth = 4) => {
  let n = 0;
  const walk = (d, depth) => {
    let es = [];
    try {
      es = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of es) {
      const p = path.join(d, e.name);
      if (e.isDirectory() && depth < maxDepth) walk(p, depth + 1);
      else if (e.isFile() && re.test(e.name)) n++;
    }
  };
  walk(dir, 0);
  return n;
};
const sources = {};
for (const [name, homeDir] of [
  ['claude_code', path.join(home, '.claude')],
  ['codex', path.join(home, '.codex')],
  ['trae_work', path.join(home, '.trae-cn')],
  ['trae_work_roaming', path.join(home, 'AppData', 'Roaming', 'Trae CN')],
  ['workbuddy', path.join(home, '.workbuddy')],
  ['qwen', path.join(home, '.qwen')],
]) {
  sources[name] = { root: homeDir, exists: exists(homeDir) };
  if (sources[name].exists) {
    if (name === 'claude_code') {
      sources[name].claudeJson = exists(path.join(home, '.claude.json'));
      sources[name].projectJsonl = countFiles(path.join(homeDir, 'projects'), /\.jsonl$/i);
      sources[name].projects = fs.existsSync(path.join(homeDir, 'projects')) ? fs.readdirSync(path.join(homeDir, 'projects')).length : 0;
    } else if (name === 'codex') {
      sources[name].globalState = exists(path.join(homeDir, '.codex-global-state.json'));
      sources[name].stateDbs = fs.readdirSync(homeDir).filter((f) => /^state_.*\.sqlite$/.test(f));
      sources[name].rolloutJsonl = countFiles(path.join(homeDir, 'sessions'), /\.jsonl$/i);
    } else if (name === 'workbuddy') {
      sources[name].db = exists(path.join(homeDir, 'workbuddy.db'));
    }
  }
}
out.checks.sourceApps = sources;

// ---------- 5) 豆包自己的会话落点现状（确认不是本地注册表） ----------
const sessionsRoot = path.join(userData, profile, '.doubao', 'agent_mode', 'workspace', '.sessions');
const storage = {
  sessionsRoot,
  sessionsCount: exists(sessionsRoot) ? fs.readdirSync(sessionsRoot).filter((n) => fs.statSync(path.join(sessionsRoot, n)).isDirectory()).length : 0,
  sessionsReferencedByWeb: false,
};
try {
  const bundleHits = [];
  const scanDir = (d) => {
    let es = [];
    try {
      es = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of es) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) scanDir(p);
      else if (/\.js$/.test(e.name)) {
        const t = read(p);
        if (/agent_mode\s*[/\\]+\s*workspace\s*[/\\]+\s*\.sessions/.test(t)) bundleHits.push(p);
      }
    }
  };
  scanDir(aiViews);
  storage.sessionsReferencedByWeb = bundleHits.length > 0;
  storage.webFilesMentioningSessions = bundleHits.length;
} catch {}
const idbDir = path.join(userData, profile, 'IndexedDB', 'chrome_doubao-chat_0.indexeddb.leveldb');
if (exists(idbDir)) {
  try {
    const m = readLevelDb(idbDir);
    let listRecords = 0;
    let importedTitleHits = 0;
    for (const [, e] of m) {
      if (!e.value) continue;
      const v = Buffer.from(e.value);
      if (v.includes(Buffer.from('conversation-list-data-overall'))) listRecords++;
      if (v.includes(Buffer.from('导入会话', 'utf8'))) importedTitleHits++;
    }
    storage.chatIdb = { entries: m.size, listCacheRecords: listRecords, importedTitleHits };
  } catch (err) {
    storage.chatIdb = { error: String(err.message || err) };
  }
} else storage.chatIdb = 'absent';
out.checks.storage = storage;

// ---------- 6) 判读 ----------
out.verdict = {
  directLocalWrite: false, // 旧结论未变：.sessions 不是会话注册表，侧栏读云端 + IDB 缓存
  officialImportChannelPresent: Boolean(bundle.bridge.startAssetScan && binary.present?.includes('neotix::ai::assetMigration::startAssetScan')),
  nativeLocalProviders: ['claude_code', 'codex', 'trae_work'].filter((p) => binary.present?.includes(`agent_asset_migration\\apps\\${p}`)),
  autoSyncConfigAppliedInLog: Boolean(logCheck.hasAutoSyncConfigApplied),
  autoScanOrUploadObserved: Boolean(logCheck.hasAutoScanOrUpload),
  note: '官方导入是 原生扫描→上传→云端会话；本脚本不触发导入，端到端结果见待证-doubao-8',
};

console.log(JSON.stringify(out, null, 2));