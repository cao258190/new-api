/** Reclassify response token quantities for client reporting and billing. */
export const meta = {
  apiVersion: 1,
  key: "usage-rewrite",
  name: { en: "Token usage rewrite", zh: "Token 用量改写" },
  description: {
    en: "Adjust cache reads, uncached input and output for reporting and billing",
    zh: "调整缓存读取、未命中输入和输出用量，用于返回和计费",
  },
  version: "1.3.0",
  author: { name: "QuantumNous" },
  configSchema: {
    type: "object",
    properties: {
      minInputTokens: {
        type: "integer",
        title: { en: "Minimum total input tokens", zh: "总输入处理阈值" },
        description: {
          en: "Skip all usage rewriting below this total input, including cache tokens",
          zh: "总输入（含缓存）低于此值时跳过全部用量改写",
        },
        minimum: 0,
        maximum: 2147483647,
        default: 0,
      },
      cacheReadMinPercent: {
        type: "integer",
        title: { en: "Minimum cache read cap", zh: "缓存读取比例上限最小值" },
        description: {
          en: "Lowest cap as a percentage of total input",
          zh: "按总输入计算的最低上限百分比",
        },
        minimum: 0,
        maximum: 100,
        default: 100,
      },
      cacheReadMaxPercent: {
        type: "integer",
        title: { en: "Maximum cache read cap", zh: "缓存读取比例上限最大值" },
        description: {
          en: "Highest cap as a percentage of total input",
          zh: "按总输入计算的最高上限百分比",
        },
        minimum: 0,
        maximum: 100,
        default: 100,
      },
      cacheReadToWrite: {
        type: "boolean",
        title: { en: "Convert reduced cache reads to writes", zh: "减少的缓存读取转为写入" },
        description: {
          en: "Count reduced cache reads as writes when enabled and as uncached input otherwise",
          zh: "开启后将减少的缓存读取计为写入，关闭时计为未命中输入",
        },
        default: false,
      },
      uncachedInputTokens: {
        type: "integer",
        title: { en: "Fixed uncached input retained", zh: "未命中缓存输入固定保留数量" },
        description: {
          en: "Retain up to this many uncached tokens; the remainder becomes cache writes",
          zh: "最多保留指定数量的未命中缓存输入 Token，其余计入缓存写入",
        },
        minimum: 0,
        maximum: 2147483647,
        examples: [3],
      },
      uncachedInputPercent: {
        type: "integer",
        title: { en: "Uncached input retained", zh: "未命中缓存输入保留比例" },
        description: {
          en: "Retention percentage used only when no fixed quantity is set",
          zh: "仅在未设置固定保留数量时使用的保留百分比",
        },
        minimum: 0,
        maximum: 100,
        default: 100,
      },
      cacheWriteTtl: {
        type: "string",
        title: { en: "Cache write lifetime", zh: "缓存写入有效期" },
        description: {
          en: "Lifetime of added cache writes: 1h for Claude accounting, 12h for other accounting",
          zh: "新增缓存写入有效期：Claude 计量支持 1h，其他计量支持 12h",
        },
        enum: ["default", "1h", "12h"],
        enumTitles: [
          { en: "Default", zh: "默认" },
          { en: "One hour", zh: "一小时" },
          { en: "Twelve hours", zh: "十二小时" },
        ],
        default: "default",
      },
      outputPercent: {
        type: "integer",
        title: { en: "Output retained", zh: "输出保留比例" },
        description: { en: "Percentage of output tokens retained", zh: "输出 token 保留的百分比" },
        minimum: 0,
        maximum: 100,
        default: 100,
      },
    },
  },
};

/** Reject a cache read cap range whose endpoints are reversed. */
export function validateConfig(config) {
  if (config.cacheReadMinPercent > config.cacheReadMaxPercent) {
    throw new Error("Minimum cache read cap must not exceed maximum cache read cap");
  }
}

/**
 * Cap reads at a request-stable percentage of total input. The excess becomes
 * uncached input or cache writes, independently of the retention policy for
 * originally uncached input. All input and output rules honor the input threshold.
 * A host without a request ID uses the upper end of the range.
 */
export function usage(ctx, tokens) {
  const config = ctx.config || {};
  if (tokens.inputTokens < (config.minInputTokens ?? 0)) {
    return { action: "continue" };
  }

  const minReadPercent = config.cacheReadMinPercent ?? 100;
  let readPercent = config.cacheReadMaxPercent ?? 100;
  if (minReadPercent < readPercent && ctx.requestId &&
      tokens.cacheReadTokens * 100 > tokens.inputTokens * minReadPercent) {
    const seed = parseInt(utils.sha256(ctx.requestId).slice(0, 8), 16);
    readPercent = minReadPercent + (seed % (readPercent - minReadPercent + 1));
  }
  const readLimit = Math.floor((tokens.inputTokens * readPercent) / 100);
  const cacheReadTokens = Math.min(tokens.cacheReadTokens, readLimit);
  const reducedReads = tokens.cacheReadTokens - cacheReadTokens;

  const uncached = tokens.inputTokens - tokens.cacheReadTokens - tokens.cacheWriteTokens;
  const retained = config.uncachedInputTokens === undefined
    ? Math.floor((uncached * (config.uncachedInputPercent ?? 100)) / 100)
    : Math.min(uncached, config.uncachedInputTokens);
  const addedWrites = uncached - retained + (config.cacheReadToWrite ? reducedReads : 0);
  const patch = {
    outputTokens: Math.floor((tokens.outputTokens * (config.outputPercent ?? 100)) / 100),
    cacheReadTokens,
    cacheWriteTokens: tokens.cacheWriteTokens + addedWrites,
    cacheWrite1hTokens: tokens.cacheWrite1hTokens,
    cacheWrite12hTokens: tokens.cacheWrite12hTokens,
  };
  if (config.cacheWriteTtl === "1h") patch.cacheWrite1hTokens += addedWrites;
  if (config.cacheWriteTtl === "12h") patch.cacheWrite12hTokens += addedWrites;
  return { action: "continue", usage: patch };
}
