// modes.mjs — 跨宿主会话模式（mode）规范化与目标宿主枚举映射
//
// 不同宿主对「执行/协作模式」命名不同：
//   OpenCode:       agent = 'build' | 'plan' | 'general' | <custom>
//   Qoder:          chat_sessions.product_mode IN ('coding', 'general')  (ASAR 兼容别名 'professional'->'coding', 'vibe'->'general')
//   WorkBuddy:      sessions.mode ('craft'|'ask'|'plan'|'expert'|'quick') + source_mode ('design'|'working'|'coding'|...)
//   ZCode:          tasks.mode IN ('build', 'edit', 'plan', 'yolo', 'guarded')
//   Kilo / Roo:     task_history/task_metadata mode ('code' | 'architect' | 'ask')
//   DSH:            session header agentPreset ('standard' | 'plan' | 'ask')
//   Codex:          turn_context.collaboration_mode.mode ('default' | 'plan')
//   CodeBuddy IDE:  conversations[].type ('craft' 等)
//
// 原则：
// 1. IR 的 session.mode 是可选规范字段，**绝不参与内容指纹或去重判定**（避免模式差异误判为分叉）。
// 2. 读侧尽量归一化到通用集合，同时把宿主原生细致字段留在 session.meta（供同族或精密目标还原）。
// 3. 写侧统一经过 targetModeFor(variant, session)：目标宿主无精确对应模式时映射为有效近似枚举，绝不触发 CHECK 约束或 ASAR 校验失败。

export const CANONICAL_MODES = Object.freeze([
  'build',
  'plan',
  'ask',
  'general',
  'yolo',
  'edit',
  'guarded',
  'quick',
  'expert',
]);

const CANONICAL_SET = new Set(CANONICAL_MODES);

const ALIAS_MAP = Object.freeze({
  build: 'build',
  coding: 'build',
  code: 'build',
  craft: 'build',
  working: 'build',
  default: 'build',
  standard: 'build',
  normal: 'build',
  execute: 'build',
  act: 'build',
  professional: 'build',

  plan: 'plan',
  architect: 'plan',
  planner: 'plan',
  planning: 'plan',

  ask: 'ask',
  chat: 'ask',
  question: 'ask',
  qa: 'ask',

  general: 'general',
  vibe: 'general',
  design: 'general',

  yolo: 'yolo',
  auto: 'yolo',
  bypass: 'yolo',

  edit: 'edit',
  guarded: 'guarded',
  quick: 'quick',
  expert: 'expert',
});

/**
 * 将宿主原生模式字符串规范化为 IR session.mode。
 * - 空值统一返回 null。
 * - 已知别名映射到 CANONICAL_MODES。
 * - 未知非空自定义模式（如 OpenCode 自定义 agent 名）保留去首尾空格后的原串，
 *   以便同族往返保留并在其他宿主按需回退到默认模式。
 *
 * @param {string|null|undefined} raw
 * @returns {string|null}
 */
export function normalizeMode(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const mapped = ALIAS_MAP[trimmed.toLowerCase()];
  return mapped ?? trimmed;
}

/**
 * WorkBuddy 模式读侧专用解析（复刻宿主 rowMode + design 模式实测规则）：
 * - 当 sourceMode 为 design / vibe 时识别为 'general'（即使 sessions.mode 存成 'craft'）。
 * - 否则按 mode || sourceMode || welcomeMode 归一化。
 *
 * @param {{ mode?: string|null, sourceMode?: string|null, welcomeMode?: string|null }} fields
 * @returns {string|null}
 */
export function workbuddyIrMode({ mode = null, sourceMode = null, welcomeMode = null } = {}) {
  const srcNorm = normalizeMode(sourceMode);
  if (srcNorm === 'general') return 'general';
  return normalizeMode(mode) ?? srcNorm ?? normalizeMode(welcomeMode);
}

const WORKBUDDY_MAP = Object.freeze({
  build: { mode: 'craft', sourceMode: 'craft' },
  plan: { mode: 'plan', sourceMode: 'plan' },
  ask: { mode: 'ask', sourceMode: 'ask' },
  general: { mode: 'craft', sourceMode: 'design' },
  quick: { mode: 'quick', sourceMode: 'quick' },
  expert: { mode: 'expert', sourceMode: 'expert' },
});

const ZCODE_ALLOWED = new Set(['build', 'edit', 'plan', 'yolo', 'guarded']);

/**
 * 计算 WorkBuddy 写侧应落库的模式三元组与 JSONL session-meta 的 sourceMode。
 * 当源侧没有模式且没有 WorkBuddy 原生元数据时全部返回 null（确保不向未声明模式的索引行强塞默认值）。
 */
function targetWorkbuddyMode(session, irMode) {
  const wbMode = typeof session?.meta?.workbuddyMode === 'string' && session.meta.workbuddyMode.trim()
    ? session.meta.workbuddyMode.trim()
    : null;
  const wbSource = typeof session?.meta?.workbuddySourceMode === 'string' && session.meta.workbuddySourceMode.trim()
    ? session.meta.workbuddySourceMode.trim()
    : null;
  const wbExpert = typeof session?.meta?.workbuddyExpertId === 'string' && session.meta.workbuddyExpertId.trim()
    ? session.meta.workbuddyExpertId.trim()
    : null;

  if (!irMode && !wbMode && !wbSource && !wbExpert) {
    return { mode: null, sourceMode: null, expertId: null, sessionMetaSourceMode: null };
  }

  const base = WORKBUDDY_MAP[irMode] ?? { mode: 'craft', sourceMode: 'craft' };
  const rawMatchesIr = (wbMode || wbSource) && workbuddyIrMode({ mode: wbMode, sourceMode: wbSource }) === irMode;
  if (rawMatchesIr) {
    const mode = wbMode ?? base.mode;
    const sourceMode = wbSource ?? base.sourceMode;
    return {
      mode,
      sourceMode,
      expertId: wbExpert,
      sessionMetaSourceMode: sourceMode,
    };
  }

  return {
    mode: base.mode,
    sourceMode: base.sourceMode,
    expertId: irMode === 'expert' ? wbExpert : null,
    sessionMetaSourceMode: base.sourceMode,
  };
}

/**
 * 将 IR 会话的模式映射到指定目标宿主的合法枚举值。
 *
 * 返回值约定：
 * - workbuddy-cn / workbuddy-intl 返回 `{ mode, sourceMode, expertId, sessionMetaSourceMode }`
 * - qoder-cn / qoder-intl / qodercli 返回 `'coding' | 'general'`
 * - zcode 返回 `'build' | 'edit' | 'plan' | 'yolo' | 'guarded'`
 * - opencode / opencode-classic 返回 agent 名称（`'build' | 'plan' | 'general'` 或自定义 agent）
 * - kilo-cli / kilo-plugin / roo-plugin / cline-plugin 返回 `'code' | 'architect' | 'ask'`
 * - dsh 返回 `'standard' | 'plan' | 'ask'` 或一致的原生 `agentPreset`
 * - codex 返回 `'default' | 'plan'`
 * - 其余宿主返回归一化后的 IR mode（可能为 null）
 *
 * @param {string} variant
 * @param {object} session
 */
export function targetModeFor(variant, session) {
  const irMode = normalizeMode(session?.mode);

  if (variant === 'workbuddy-cn' || variant === 'workbuddy-intl') {
    return targetWorkbuddyMode(session, irMode);
  }

  if (variant === 'qoder-cn' || variant === 'qoder-intl' || variant === 'qodercli') {
    return irMode === 'general' ? 'general' : 'coding';
  }

  if (variant === 'zcode') {
    return irMode && ZCODE_ALLOWED.has(irMode) ? irMode : 'build';
  }

  if (variant === 'opencode' || variant === 'opencode-classic' || variant === 'mimo') {
    if (irMode === 'plan') return 'plan';
    const rawAgent = String(session?.meta?.agent ?? '').trim();
    const isPlaceholder = !rawAgent || rawAgent === 'session-sync' || rawAgent === 'zcode-agent';
    if (!isPlaceholder && (!irMode || normalizeMode(rawAgent) === irMode)) return rawAgent;
    if (irMode && !CANONICAL_SET.has(irMode)) return irMode;
    return 'build';
  }

  if (variant === 'kilo' || variant === 'roo') {
    if (irMode === 'plan') return 'architect';
    if (irMode === 'ask' || irMode === 'general') return 'ask';
    const rawKilo = String(session?.meta?.kiloMode ?? '').trim();
    if (rawKilo && (!irMode || normalizeMode(rawKilo) === irMode)) return rawKilo;
    return 'code';
  }

  if (variant === 'codebuddy-ide') {
    if (irMode === 'plan') return 'plan';
    if (irMode === 'ask') return 'ask';
    const rawConv = String(session?.meta?.conversationType ?? '').trim();
    if ((rawConv === 'craft' || rawConv === 'ask' || rawConv === 'plan') && (!irMode || normalizeMode(rawConv) === irMode)) {
      return rawConv;
    }
    return 'craft';
  }

  if (variant === 'dsh') {
    const rawPreset = String(session?.meta?.agentPreset ?? '').trim();
    if (rawPreset && (!irMode || normalizeMode(rawPreset) === irMode)) return rawPreset;
    if (irMode === 'plan') return 'plan';
    if (irMode === 'ask') return 'ask';
    return 'standard';
  }

  if (variant === 'codex') {
    return irMode === 'plan' ? 'plan' : 'default';
  }

  return irMode;
}
