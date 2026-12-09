/**
 * 结果档案（result profile）—— 作者撰写层的**数据契约**。
 *
 * 背景：参考稿（comebrief-result-page-handoff）的结果页有 7 个区块，其中
 * 「Stats / Superpowers / Compatibility / Stubby says」在线上 `raw_data` 里
 * **一个字都没有**。线上 22 个测验、约 88 条结果，每条只有
 * `{ title, description, image_url, min_score, max_score }`。
 *
 * 所以新增这一层，只加不删：作者愿意写就把这几段写进 `results[i]`（可以平铺，
 * 也可以塞进 `results[i].profile`），不愿意写就由 `lib/quiz-result.ts` 用真实
 * 答案派生。**两端都不能让页面崩**，所以这里的解析一律「尽力而为」：
 * 任何字段类型不对、超长、枚举不认识，都是丢弃该字段而不是抛异常。
 *
 * 为什么单独一个文件而不是塞进 `lib/quiz.ts`：
 *   `quiz.ts` 只关心「怎么算分」，这一层只关心「结果长什么样」。两边都依赖
 *   这些类型，抽出来就不会出现 `quiz.ts ↔ quiz-result.ts` 的循环依赖。
 */

/* ============================================================================
   枚举：与 handoff 参考稿的 sprite / icon 集一一对应
   ========================================================================== */

/**
 * 结果的 4 个姿态。**顺序即参考稿 `stubby-sprite.svg` 里的定义顺序**，
 * 派生姿态时按下标取模，改顺序会让已有结果的原型换脸（视觉上等于换了一个
 * 吉祥物），所以只能追加、不能重排。
 *
 * 换 IP 后这四个值**没有改名**：它们是数据，`lib/folk.ts` 的
 * `FOLK_CHARACTER_FOR_POSE` 负责把它们翻译成 Folk cast 的某一只。
 */
export const RESULT_POSES = ["shades", "wave", "love", "worry"] as const;

export type ResultPose = (typeof RESULT_POSES)[number];

/**
 * Superpowers 的图标 id。参考稿只给了 3 个（star / plane / cup），这里补 3 个
 * 同笔触的（bolt / heart / eye）供后续测验使用 —— **渲染端必须对未知 id 兜底
 * 成 star**，否则作者手写一个 `"rocket"` 就会渲染出一个空圆圈。
 */
export const RESULT_POWER_ICONS = ["star", "plane", "cup", "bolt", "heart", "eye"] as const;

export type ResultPowerIcon = (typeof RESULT_POWER_ICONS)[number];

/** 参考稿里 stats 最多 5 条、powers 最多 3 条（版式决定的，不是口味问题）。 */
export const MAX_RESULT_STATS = 5;
export const MAX_RESULT_POWERS = 3;

/* ============================================================================
   类型
   ========================================================================== */

/** 一条数据条。`value` 一律 0-100 的整数 —— 版式是百分比进度条，不是原始分。 */
export type ResultStat = { label: string; value: number };

export type ResultPower = { icon: ResultPowerIcon; title: string; desc: string };

/**
 * 配对结果（best / avoid）。
 *
 * 作者只需要写 `id`（同一测验里其它结果的 id）或 `title`；两个都写也行，
 * `title` 优先。`pose` 不写时由渲染端按标题派生，保证同一个原型每次长得一样。
 */
export type AuthoredMatch = {
  id: string;
  title: string;
  pose: ResultPose | null;
};

/** 归一后的作者撰写层。所有字段都「可空」——空 = 交给派生层。 */
export type AuthoredProfile = {
  pose: ResultPose | null;
  headline: string;
  summary: string;
  stats: ResultStat[];
  powers: ResultPower[];
  bestMatch: AuthoredMatch | null;
  avoidMatch: AuthoredMatch | null;
  quote: string;
  quotePose: ResultPose | null;
};

/* ============================================================================
   解析
   ========================================================================== */

function isPlainObject(value: unknown): value is Record<string, any> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 取第一个非空字符串并 trim。不用 `||` 链：`"   "` 也是真值。 */
function firstText(...values: unknown[]): string {
  for (let i = 0; i < values.length; i += 1) {
    const value = values[i];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

export function parseResultPose(value: unknown): ResultPose | null {
  const text = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!text) return null;
  // `as ResultPose` 只是为了过 indexOf 的签名；返回值仍来自白名单本身。
  const index = RESULT_POSES.indexOf(text as ResultPose);
  return index >= 0 ? RESULT_POSES[index] : null;
}

function parsePowerIcon(value: unknown): ResultPowerIcon {
  const text = typeof value === "string" ? value.trim().toLowerCase() : "";
  const index = RESULT_POWER_ICONS.indexOf(text as ResultPowerIcon);
  // 未知图标兜底成 star：宁可画一个能看的星星，也不要一个空圆圈。
  return index >= 0 ? RESULT_POWER_ICONS[index] : "star";
}

/** 把任意值收敛成 0-100 的整数；不是有限数字时返回 `null`（区分 0 与缺失）。 */
function toPercent(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function parseStats(value: unknown): ResultStat[] {
  if (!Array.isArray(value)) return [];
  const out: ResultStat[] = [];

  for (let i = 0; i < value.length && out.length < MAX_RESULT_STATS; i += 1) {
    const raw = value[i];
    if (!isPlainObject(raw)) continue;

    // `value` 是契约字段；`score` / `pct` 是宽容别名（批量生成时最容易写错这两处）。
    const percent = toPercent(raw.value ?? raw.score ?? raw.pct);
    const label = firstText(raw.label, raw.name, raw.title);
    if (!label || percent === null) continue;

    out.push({ label: label.slice(0, 24), value: percent });
  }

  return out;
}

function parsePowers(value: unknown): ResultPower[] {
  if (!Array.isArray(value)) return [];
  const out: ResultPower[] = [];

  for (let i = 0; i < value.length && out.length < MAX_RESULT_POWERS; i += 1) {
    const raw = value[i];
    if (!isPlainObject(raw)) continue;

    const title = firstText(raw.title, raw.name, raw.label);
    if (!title) continue;

    out.push({
      icon: parsePowerIcon(raw.icon),
      title: title.slice(0, 60),
      // desc 允许缺失：参考稿里 desc 是第二行小字，宁可少一行，也不要重复标题。
      desc: firstText(raw.desc, raw.description, raw.text).slice(0, 160),
    });
  }

  return out;
}

function parseMatch(value: unknown): AuthoredMatch | null {
  // 允许作者只写一个字符串 id/title，比强制写对象省事，也少一处格式错误。
  if (typeof value === "string") {
    const text = value.trim();
    return text ? { id: "", title: text, pose: null } : null;
  }

  if (!isPlainObject(value)) return null;

  const id = firstText(value.id, value.resultId, value.result_id);
  const title = firstText(value.title, value.name);
  if (!id && !title) return null;

  return { id, title, pose: parseResultPose(value.pose) };
}

/**
 * 归一一条结果的作者撰写层。
 *
 * 同时接受两种写法，**这是刻意为之**：
 *
 *   1. 平铺（handoff 的 `result-data.example.json` 就是这种）
 *        { "pose": "shades", "headline": "…", "says": "…", "match": { "best": … } }
 *   2. 嵌套在 `profile` 里（后台编辑页写起来更清楚）
 *        { "profile": { "pose": "shades", … } }
 *
 * 返回 `null` 表示「这条结果没有任何撰写内容」——调用方据此整段交给派生层，
 * 而不是渲染一堆空区块。
 */
export function parseAuthoredProfile(raw: unknown): AuthoredProfile | null {
  if (!isPlainObject(raw)) return null;

  // 嵌套优先：作者两处都写了的时候，`profile` 是更明确的那一份。
  const source = isPlainObject(raw.profile) ? raw.profile : raw;

  const match = isPlainObject(raw.match) ? raw.match : {};
  const stats = parseStats(source.stats ?? raw.stats);
  const powers = parsePowers(source.powers ?? raw.powers);
  const bestMatch =
    parseMatch(source.bestMatch ?? raw.bestMatch) ??
    parseMatch(match.best) ??
    parseMatch(source.bestMatchId ?? raw.bestMatchId);
  const avoidMatch =
    parseMatch(source.avoidMatch ?? raw.avoidMatch) ??
    parseMatch(match.avoid) ??
    parseMatch(source.avoidMatchId ?? raw.avoidMatchId);

  // `quote` 是契约名，`says` 是 handoff 示例里的名字 —— 两个都认，先写的赢。
  const quote = firstText(source.quote, raw.quote, source.says, raw.says);
  const quotePose =
    parseResultPose(source.quotePose ?? raw.quotePose) ??
    parseResultPose(source.saysPose ?? raw.saysPose);

  const profile: AuthoredProfile = {
    pose: parseResultPose(source.pose ?? raw.pose),
    headline: firstText(source.headline, raw.headline).slice(0, 220),
    summary: firstText(source.summary, raw.summary).slice(0, 900),
    stats,
    powers,
    bestMatch,
    avoidMatch,
    quote: quote.slice(0, 220),
    quotePose,
  };

  const hasContent =
    profile.pose !== null ||
    profile.headline !== "" ||
    profile.summary !== "" ||
    profile.stats.length > 0 ||
    profile.powers.length > 0 ||
    profile.bestMatch !== null ||
    profile.avoidMatch !== null ||
    profile.quote !== "";

  return hasContent ? profile : null;
}
