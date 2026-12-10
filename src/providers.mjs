// providers.mjs — 各家宿主的「Provider / Runtime 模型」登记表 + 配置发现
//
// Provider / Runtime 与账号归属（accounts.mjs）相互正交：
//   - 账号回答「这条会话归属哪个用户账户」；
//   - Provider 回答「这条会话当前在哪个模型提供商/运行时分桶下」。
// 覆盖全部 ALL_VARIANTS，区分三档：
//   - partition：主列表真正按 model_provider 过滤分区（目前仅 codex），支持 switch-provider；
//   - fixed：索引/消息携带固定单一 provider 标识（zcode='glm', minimax='pi-agent'/'mavis'），不可独立切桶；
//   - none：列表不按 model_provider 分桶过滤。
import fs from 'node:fs';
import path from 'node:path';
import { codexRoot } from './hosts.mjs';

export const PROVIDER_PARTITION = 'partition';

export const PROVIDER_MODEL = {
  codex: {
    kind: PROVIDER_PARTITION,
    column: 'threads.model_provider',
    configFile: 'config.toml',
    evidence: '~/.codex/state_<N>.sqlite 的 threads.model_provider（codex.exe SQL 按 threads.model_provider IN (...) 与 ~/.codex/config.toml 顶层 model_provider 匹配）；switch-provider 仅改写 threads.model_provider，不触碰 rollout 正文',
  },
  zcode: {
    kind: 'fixed',
    provider: 'glm',
    evidence: '~/.zcode/v2/tasks-index.sqlite 的 tasks.provider 列固定写入 "glm"（credentials.json 的 oauth:active_provider 管登录凭据，非会话列表分区）；不支持独立切 provider',
  },
  minimax: {
    kind: 'fixed',
    provider: 'pi-agent',
    aliases: ['mavis'],
    evidence: 'MiniMax Agent 使用固定运行时标识（pi-agent / mavis）；local_runtime_sessions 不按多 provider 分区过滤',
  },
  opencode: { kind: 'none', evidence: 'OpenCode 按 project/directory 分组；模型与 provider 记录在每条消息 model 对象中，会话列表不按 model_provider 分区' },
  claude: { kind: 'none', evidence: 'Claude Code 按 projects/<cwd-slug>/ 目录平铺；会话清单不按 model_provider 分区' },
  pi: { kind: 'none', evidence: 'Pi 按 --<cwd>-- 目录分组；model provider 为运行时调用参数，不分区会话列表' },
  antigravity: { kind: 'none', evidence: 'Antigravity Hub 会话库与摘要库无 model_provider 分桶过滤' },
  codebuddy: { kind: 'none', evidence: 'CodeBuddy Code 按 projects/<slug>/<id>.jsonl 平铺；无 model_provider 分区' },
  'codebuddy-ide': { kind: 'none', evidence: 'CodeBuddy IDE / 插件按账号+IDE+workspace md5 目录隔离；无 model_provider 分区' },
  'workbuddy-cn': { kind: 'none', evidence: 'WorkBuddy 中文版按 user_id + space_id 分区；sessions.model 不参与多 provider 过滤' },
  'workbuddy-intl': { kind: 'none', evidence: 'WorkBuddy 国际版按 user_id + space_id 分区；sessions.model 不参与多 provider 过滤' },
  'qoder-cn': { kind: 'none', evidence: 'Qoder 中文版按 chat_sessions.workspace_id 分组，无 model_provider 分区' },
  'qoder-intl': { kind: 'none', evidence: 'Qoder 国际版按 chat_sessions.workspace_id 分组，无 model_provider 分区' },
  mimo: { kind: 'none', evidence: 'Xiaomi MiMo 按 session/project 管理，无 model_provider 分区' },
  dsh: { kind: 'none', evidence: 'DSH 凭据池按供应商计费，会话列表只按 workspace 分组，不按 provider 分区' },
  freebuff: { kind: 'none', evidence: 'Freebuff 按 projects/<basename>/chats/ 存储，无 model_provider 分区' },
  cline: { kind: 'none', evidence: 'Cline 4.x 会话元数据 provider 仅作展示属性，sessions 表按 is_subagent+时间查询，不按 provider 过滤' },
  kilo: { kind: 'none', evidence: 'Kilo Code 按任务/会话库展示，无 model_provider 分区' },
  roo: { kind: 'none', evidence: 'Roo Code 按全局任务列表展示，无 model_provider 分区' },
  cursor: { kind: 'none', evidence: 'Cursor 按 composerData / store.db 管理，无 model_provider 分区' },
  doubao: { kind: 'none', evidence: 'Doubao 按工作区 chatId 平铺，本地无 model_provider 分区' },
};

export const PROVIDER_PARTITIONED_VARIANTS = Object.entries(PROVIDER_MODEL)
  .filter(([, m]) => m.kind === PROVIDER_PARTITION)
  .map(([v]) => v);

export function providerModelOf(variant) {
  return PROVIDER_MODEL[variant] ?? { kind: 'unknown', evidence: '未登记：尚未取证该变体的 provider 模型' };
}

/**
 * 解析 Codex `<CODEX_HOME>/config.toml` 的最小安全集：
 * - 只取首个 `[section]` 之前的顶层 `model_provider = "..."`；
 * - 只取 `[model_providers.<name>]` / `[model_providers."<name>"]` 段名列表；
 * - 绝不读取或暴露 api_key / token 等凭据值。
 */
export function parseCodexConfigToml(text) {
  const result = { modelProvider: null, sections: [] };
  const seen = new Set();
  let inSection = false;
  for (const rawLine of String(text ?? '').split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const sec = trimmed.match(/^\[([^\]]+)\]/);
    if (sec) {
      inSection = true;
      const body = sec[1].trim();
      const mpMatch = body.match(/^model_providers\.(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_.-]+))(?:\.|$)/);
      const name = mpMatch ? (mpMatch[1] ?? mpMatch[2] ?? mpMatch[3] ?? '').trim() : '';
      if (name && !seen.has(name)) {
        seen.add(name);
        result.sections.push(name);
      }
      continue;
    }
    if (!inSection && result.modelProvider === null) {
      const kv = trimmed.match(/^model_provider\s*=\s*(?:"([^"]*)"|'([^']*)')/);
      if (kv) {
        const val = (kv[1] ?? kv[2] ?? '').trim();
        if (val) result.modelProvider = val;
      }
    }
  }
  return result;
}

export function codexConfigFile(ctx) {
  return path.join(codexRoot(ctx).path, 'config.toml');
}

function readCodexConfig(ctx) {
  const file = codexConfigFile(ctx);
  if (!file) return null;
  try {
    if (!fs.existsSync(file)) return null;
    return { file, ...parseCodexConfigToml(fs.readFileSync(file, 'utf8')) };
  } catch {
    return null;
  }
}

/**
 * 读取目标宿主当前活跃 Provider：
 * - codex：`config.toml` 存在且含顶层 `model_provider` → `{ id, source: 'config.toml' }`；
 *          `config.toml` 存在但未写该键 → Codex CLI 默认 `'openai'`（`source: 'config.toml:default'`）；
 *          `config.toml` 不存在 → 返回 `null`（写侧保留 `'custom'` 向后兼容兜底）。
 * - fixed → `{ id: model.provider, source: 'fixed' }`。
 * - none → `null`。
 */
export function currentProvider(variant, ctx) {
  const model = providerModelOf(variant);
  if (variant === 'codex') {
    const cfg = readCodexConfig(ctx);
    if (!cfg) return null;
    if (cfg.modelProvider) {
      return { variant: 'codex', id: cfg.modelProvider, source: 'config.toml', configPath: cfg.file };
    }
    return { variant: 'codex', id: 'openai', source: 'config.toml:default', configPath: cfg.file };
  }
  if (model.kind === 'fixed' && model.provider) {
    return { variant, id: model.provider, source: 'fixed' };
  }
  return null;
}

/**
 * 列出目标宿主配置文件里声明过的 provider 名称（如 codex 的 `'openai'` 与 `[model_providers.*]`）。
 */
export function configuredProviders(variant, ctx) {
  const model = providerModelOf(variant);
  if (variant === 'codex') {
    const cfg = readCodexConfig(ctx);
    if (!cfg) return [];
    const list = ['openai'];
    for (const s of cfg.sections) {
      if (!list.includes(s)) list.push(s);
    }
    if (cfg.modelProvider && !list.includes(cfg.modelProvider)) list.push(cfg.modelProvider);
    return list;
  }
  if (model.kind === 'fixed' && model.provider) {
    return [model.provider, ...(model.aliases ?? [])];
  }
  return [];
}

/**
 * 单个变体的 Provider 模型与本机实测实况（只读）。
 */
export function describeProviders(variant, ctx, { getWriter } = {}) {
  const model = providerModelOf(variant);
  const current = currentProvider(variant, ctx);
  const configured = configuredProviders(variant, ctx);
  const out = {
    variant,
    providerModel: model.kind,
    evidence: model.evidence,
    column: model.column ?? null,
    configFile: model.configFile ?? null,
    current,
    configured,
    providers: [],
    notes: [],
  };

  if (model.kind === PROVIDER_PARTITION) {
    const writer = getWriter?.(variant);
    if (typeof writer?.listProviders === 'function') {
      try {
        const r = writer.listProviders(ctx, { current, configured });
        if (r?.ok) {
          out.providers = r.providers ?? [];
          if (r.current !== undefined) out.current = r.current;
          for (const w of r.warnings ?? []) out.notes.push(w);
          return out;
        }
        if (r?.error) out.notes.push(`listProviders: ${r.error}`);
      } catch (err) {
        out.notes.push(`listProviders-failed: ${String(err?.message ?? err)}`);
      }
    }
  }

  if (model.kind === 'fixed' && model.provider) {
    out.providers = [{ id: model.provider, ...(model.aliases ? { aliases: model.aliases } : {}), isCurrent: true, fixed: true }];
  }
  return out;
}
