/**
 * 原型轴打分（`model: 'axes'`）—— **前端运行时**的那一半。
 *
 * 权威实现（含 12 项发布前检查、全枚举、抽样）在后台仓库：
 * `Sass/lib/quizAxes.ts` + `Sass/scripts/check-quiz.mjs`。
 * 这里只搬「一份答案 → 一个结果」所必需的东西，以及一个容忍的适配层。
 *
 * 为什么必须分成两份而不是共享一个包：两个仓库各自独立部署（后台是管理端，
 * 这里是面向访客的站点），没有 monorepo 链接；把 700 行检查逻辑复制过来只会
 * 变成两份会漂移的代码。所以切分口径是**职责**，不是「谁懒」：
 *
 *   后台  写卷的人需要知道「这么改会不会让某个原型再也抽不到」→ 全枚举 + 12 项检查
 *   前台  访客只提交一次答案，只需要「最高分原型胜、平局按声明顺序」这条仲裁
 *
 * 两边共用**同一套仲裁规则**（下面三条），这是 `Sass/docs/quiz-axes.md` 里
 * 「枚举说 20%，线上就该是 20%」能成立的前提。改规则必须两边一起改：
 *
 *   ① 总分最高的原型胜；
 *   ② 平局按 `archetypes` 的声明顺序取靠前的那个（同一份答案永远同一结果）；
 *   ③ 平局不算错 —— 但排在前面的那个赢，不做随机。
 *
 * 纯函数、不读环境变量。唯一的依赖是 `lib/quiz-profile.ts` 的 `RESULT_POSES`
 * （姿态白名单只有那 4 个值，抄一份过来迟早漂移；那个文件是叶子模块，不会成环）。
 * 除它之外不 import 任何运行时模块（`lib/quiz.ts` 依赖它，反过来不能成立）。
 */

import type { QuizReport } from "./quiz-report";
import { RESULT_POSES, type ResultPose } from "./quiz-profile";

/** 模型名。写进 `raw_data.model`，也写进 `quizzes.scoring_mode`。 */
export const AXE_MODEL = "axes";

/** 单格权重上限（0 = 不为该原型加分；超过 3 会让一题就决定胜负）。 */
export const MAX_WEIGHT = 3;

/**
 * `matchPct` 封顶 97（决策 2026-11-06）：100% 读起来像机器算的，也会和
 * 「必中」这个承诺绑死。下限 1 是为了避免一题没答时页面印一个 `0%`。
 */
export const MATCH_PCT_CAP = 97;

/** 每个原型的权重表。只写非 0 的格子，没写的按 0 算。 */
export type AxeWeights = Record<string, number>;

/**
 * 结果页「答案地图」的四个角。
 *
 * 只在 `archetypes[].quadrant` 上出现，四个原型各占一个；作者没写时前台
 * **不画地图**（02 整段不渲染），不从权重反推位置 —— 象限是语义，不是分数。
 */
export type AxeQuadrant = "TL" | "TR" | "BL" | "BR";

export const AXE_QUADRANTS: readonly AxeQuadrant[] = ["TL", "TR", "BL", "BR"];

/** 吉祥物姿态，与 `lib/quiz-profile.ts` 的 `RESULT_POSES` 同一套值。 */
export type AxePose = ResultPose;

/** 一条轴：`neg` = 左侧 / 下方（−1），`pos` = 右侧 / 上方（+1）。 */
export type AxeAxis = { neg: string; pos: string };

export type AxeAxes = { x: AxeAxis; y: AxeAxis };

/**
 * 一个原型（= 一条结果）。
 *
 * 字段与 `raw_data.archetypes[]` 一一对应；除了 `id` / `name`，其余都可缺 ——
 * 缺了只影响结果页那一段的丰满度，不影响胜负判定。
 */
export type AxeArchetype = {
  report?: QuizReport;
  /** 稳定 id，是权重表的键；改它等于换结果。 */
  id: string;
  /** 印在票根 / 海报上的名字。 */
  name: string;
  /** 矩阵表头 / 分布条标签用的短名，没有就取 `name`。 */
  short?: string;
  /** 结果页的大字那句。 */
  headline?: string;
  /** 大字下面那段解释。 */
  summary?: string;
  /** 结果页 / 海报上的引语。 */
  quote?: string;
  /**
   * 作者写的三条小数据（`"8.4k memes archived"` 这种**展示文案**，不是百分比）。
   *
   * ⚠️ 和 `ResultStat` 的区别：那边是 `{ label, value }` 的进度条，这里的
   * strings 是「印在海报上的字」。别把字符串塞进百分比槽。
   */
  stats?: string[];
  /** 票根上的小标签（≤ 4 个、每个 ≤ 18 字，由后台的 `pills` 检查把关）。 */
  pills?: string[];
  /** 答案地图上的角。四个原型各占一个；缺一个前台就不画地图。 */
  quadrant?: AxeQuadrant;
  /** 象限色（`#RRGGBB`）：地图色块与配比条段色。 */
  color?: string;
  /** 吉祥物姿态；缺了按 id 哈希派生（可能和别的原型撞脸）。 */
  pose?: AxePose;
};

export type AxeOption = {
  id?: string;
  text: string;
  weights: AxeWeights;
  /**
   * 这个动作本身的能量 1–3。三块仪表里的 `Intensity` 就是已选选项的平均值。
   * 缺了 → 那块仪表不渲染（不拿权重反推：权重说「偏谁」，这里说「多费劲」）。
   */
  intensity?: number;
  /** 「多数人不会那么选」的那一档，用来算 `Bold picks`。 */
  bold?: boolean;
};

export type AxeQuestion = {
  id?: string;
  /** 场景标签（`"Monday, 9:03 AM"`），结果页不展示，留给后台矩阵。 */
  scene?: string;
  title: string;
  options: AxeOption[];
};

export type AxeQuiz = {
  title?: string;
  model: typeof AXE_MODEL;
  archetypes: AxeArchetype[];
  questions: AxeQuestion[];
  /** 两条轴的四端标签；缺了答案地图不渲染。 */
  axes?: AxeAxes;
};

/* ============================================================================
   适配层：库里的 raw_data 长什么样都可能，先洗成上面的形状
   ========================================================================== */

function isPlainObject(value: unknown): value is Record<string, any> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function asText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** 权重归一：任何非有限数字按 0；越界夹到 0–`MAX_WEIGHT`；取整。 */
function toWeight(value: unknown): number {
  const n = typeof value === "number" ? value : Number(String(value ?? "").replace(/[^\d.-]/g, ""));
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(MAX_WEIGHT, Math.round(n)));
}

/** 象限 / 姿态走白名单（小写、带空格的写法在库里真实存在）。 */
function toQuadrant(value: unknown): AxeQuadrant | null {
  const text = asText(value).toUpperCase();
  for (let i = 0; i < AXE_QUADRANTS.length; i += 1) {
    if (AXE_QUADRANTS[i] === text) return AXE_QUADRANTS[i];
  }
  return null;
}

function toPose(value: unknown): AxePose | null {
  const text = asText(value).toLowerCase();
  for (let i = 0; i < RESULT_POSES.length; i += 1) {
    if (RESULT_POSES[i] === text) return RESULT_POSES[i];
  }
  return null;
}

/**
 * 颜色只认 `#RRGGBB`。
 *
 * 不接受 `#fff` / `rgb()` / 命名色：这三个都会在 SVG 的 `fill` 上「看起来能用」，
 * 但地图的色块是 `fill-opacity` 叠加出来的，短码在部分浏览器上会和叠加层
 * 算出不同的结果 —— 同一张图在两台手机上深浅不一，最难查。
 */
function toColor(value: unknown): string | null {
  const text = asText(value);
  return /^#[0-9a-f]{6}$/i.test(text) ? text : null;
}

function toIntensity(value: unknown): number | null {
  const n = typeof value === "number" ? value : Number(String(value ?? "").replace(/[^\d.-]/g, ""));
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.max(1, Math.min(3, Math.round(n)));
}

function toAxis(value: unknown): AxeAxis | null {
  if (!isPlainObject(value)) return null;
  const neg = asText(value.neg);
  const pos = asText(value.pos);
  return neg && pos ? { neg, pos } : null;
}

/**
 * 只认 `model === "axes"`。
 *
 * 另外两个模型（`score` / `personality`）一律返回 `false` —— 这是零回归的
 * 唯一保证：旧卷哪怕长得很像矩阵，也不会被这里抢走。
 */
export function isAxeQuiz(raw: unknown): boolean {
  return isPlainObject(raw) && raw.model === AXE_MODEL;
}

export type AxeNormalizeResult = {
  quiz: AxeQuiz;
  /** 结构上被纠正的地方（未知原型 id、权重越界、缺名字…），给编辑器显示。 */
  issues: string[];
};

/**
 * 容忍地读一份 axes 卷。返回 `null` 表示「这不是 axes 卷」，调用方继续走旧路径。
 *
 * 和后台 `normalizeAxeQuiz()` 是同一份行为（这也是两边唯一需要保持逐字一致的
 * 地方）：
 *   · 缺 `archetypes` → 从所有选项权重的键名里推（老草稿可能只写了权重表）；
 *   · 权重可以写在 `weights` 或 `w` 上（`weights` 优先）；
 *   · 越界权重夹住并留痕，而不是整卷报废 —— 前台面对的是访客，宁可少一格分。
 */
export function normalizeAxeQuiz(raw: unknown): AxeNormalizeResult | null {
  if (!isAxeQuiz(raw)) return null;

  const src = raw as Record<string, any>;
  const issues: string[] = [];

  const questions: AxeQuestion[] = (Array.isArray(src.questions) ? src.questions : [])
    .filter(isPlainObject)
    .map((q: Record<string, any>, qi: number) => {
      const options: AxeOption[] = (Array.isArray(q.options) ? q.options : [])
        .filter(isPlainObject)
        .map((o: Record<string, any>, oi: number) => {
          const bag = isPlainObject(o.weights) ? o.weights : isPlainObject(o.w) ? o.w : {};
          const weights: AxeWeights = {};

          // `Object.keys` + 下标循环而不是 `for…of Object.entries`：
          // tsconfig 的 target 是 es5，迭代器语法要额外开 downlevelIteration。
          const keys = Object.keys(bag);
          for (let i = 0; i < keys.length; i += 1) {
            const key = asText(keys[i]);
            if (!key) continue;

            const value = bag[keys[i]];
            const n = typeof value === "number" ? value : Number(value);
            if (!Number.isFinite(n)) {
              issues.push(`Q${qi + 1} 选项 ${oi + 1} 的 ${key} 不是数字，按 0 算`);
              continue;
            }
            if (n < 0 || n > MAX_WEIGHT) {
              issues.push(`Q${qi + 1} 选项 ${oi + 1} 的 ${key} = ${n} 越界（0–${MAX_WEIGHT}），已夹住`);
            }

            const clamped = toWeight(n);
            if (clamped > 0) weights[key] = clamped;
          }

          const option: AxeOption = { id: asText(o.id) || `o${oi + 1}`, text: asText(o.text), weights };

          // 只有作者写了才带上：库里旧卷不该被前台「读出」一堆 undefined。
          if (o.intensity !== undefined && o.intensity !== null && o.intensity !== "") {
            const intensity = toIntensity(o.intensity);
            if (intensity === null) {
              issues.push(`Q${qi + 1} 选项 ${oi + 1} 的 intensity 不是 1–3，已忽略`);
            } else {
              option.intensity = intensity;
            }
          }
          if (o.bold === true || o.bold === 1 || o.bold === "true") option.bold = true;
          else if (o.bold === false || o.bold === 0 || o.bold === "false") option.bold = false;

          return option;
        });

      return {
        id: asText(q.id) || `q${qi + 1}`,
        scene: asText(q.scene) || undefined,
        title: asText(q.title),
        options,
      };
    });

  const declared: AxeArchetype[] = (Array.isArray(src.archetypes) ? src.archetypes : [])
    .filter(isPlainObject)
    .map((a: Record<string, any>, ai: number) => {
      const archetype: AxeArchetype = {
        id: asText(a.id) || `a${ai + 1}`,
        name: asText(a.name) || asText(a.id) || `Archetype ${ai + 1}`,
        short: asText(a.short) || undefined,
        headline: asText(a.headline) || undefined,
        summary: asText(a.summary) || undefined,
        quote: asText(a.quote) || undefined,
        stats: Array.isArray(a.stats) ? (a.stats as unknown[]).map(asText).filter(Boolean) : undefined,
        pills: Array.isArray(a.pills) ? (a.pills as unknown[]).map(asText).filter(Boolean) : undefined,
      };

      if (isPlainObject(a.report)) {
        const { core, mechanics, strengths, blind, takeaway, scenario } = a.report;
        if ([core, mechanics, strengths, blind, takeaway, scenario].every((part) => typeof part === "string" && part.trim())) {
          archetype.report = { core, mechanics, strengths, blind, takeaway, scenario };
        }
      }

      // 结果页 v3 的三格：认不出就**丢掉并留痕**，不猜。
      // 猜出来的象限会把作者摆错位置，而且错得和人写的一模一样。
      if (a.quadrant !== undefined && a.quadrant !== null && a.quadrant !== "") {
        const quadrant = toQuadrant(a.quadrant);
        if (quadrant === null) {
          issues.push(`原型「${archetype.name}」的 quadrant 不是 TL/TR/BL/BR，已忽略`);
        } else {
          archetype.quadrant = quadrant;
        }
      }
      if (a.color !== undefined && a.color !== null && a.color !== "") {
        const color = toColor(a.color);
        if (color === null) issues.push(`原型「${archetype.name}」的 color 不是 #RRGGBB，已忽略`);
        else archetype.color = color;
      }
      if (a.pose !== undefined && a.pose !== null && a.pose !== "") {
        const pose = toPose(a.pose);
        if (pose === null) issues.push(`原型「${archetype.name}」的 pose 不在白名单里，已忽略`);
        else archetype.pose = pose;
      }

      return archetype;
    });

  // 没声明 archetypes：从权重表的键里推，顺序取第一次出现的顺序（稳定、可 diff）。
  let archetypes: AxeArchetype[] = declared;
  if (!archetypes.length) {
    const seen: string[] = [];
    for (let qi = 0; qi < questions.length; qi += 1) {
      const options = questions[qi].options;
      for (let oi = 0; oi < options.length; oi += 1) {
        const keys = Object.keys(options[oi].weights);
        for (let ki = 0; ki < keys.length; ki += 1) {
          if (seen.indexOf(keys[ki]) < 0) seen.push(keys[ki]);
        }
      }
    }
    if (seen.length) issues.push("没有 archetypes 声明，按选项权重里出现的原型名字补齐");
    archetypes = seen.map((id) => ({ id, name: id }));
  }

  // 未声明的原型 id 直接从权重里删掉：留着会让分数算到一个不存在的列上。
  const known: Record<string, true> = {};
  for (let i = 0; i < archetypes.length; i += 1) known[archetypes[i].id] = true;

  for (let qi = 0; qi < questions.length; qi += 1) {
    const options = questions[qi].options;
    for (let oi = 0; oi < options.length; oi += 1) {
      const ids = Object.keys(options[oi].weights);
      for (let ii = 0; ii < ids.length; ii += 1) {
        if (!known[ids[ii]]) {
          issues.push(`选项权重里出现了未声明的原型 ${ids[ii]}，已忽略`);
          delete options[oi].weights[ids[ii]];
        }
      }
    }
  }

  // 同名 id 只留第一个：重复的列会让「平局取声明顺序」变成一句空话。
  const unique: AxeArchetype[] = [];
  for (let i = 0; i < archetypes.length; i += 1) {
    let dup = false;
    for (let j = 0; j < unique.length; j += 1) {
      if (unique[j].id === archetypes[i].id) {
        dup = true;
        break;
      }
    }
    if (dup) issues.push(`原型 id 重复：${archetypes[i].id}（只留第一个）`);
    else unique.push(archetypes[i]);
  }

  if (!unique.length) issues.push("一个原型都没有：没有结果可落点");

  const axesSrc = isPlainObject(src.axes) ? src.axes : null;
  const axisX = axesSrc ? toAxis(axesSrc.x) : null;
  const axisY = axesSrc ? toAxis(axesSrc.y) : null;
  const axes: AxeAxes | null = axisX && axisY ? { x: axisX, y: axisY } : null;
  if (axesSrc && !axes) issues.push("axes 需要 x / y 两条轴、每条都要有 neg 与 pos 两端标签");

  const quiz: AxeQuiz = {
    title: asText(src.title) || undefined,
    model: AXE_MODEL,
    archetypes: unique,
    questions,
  };
  if (axes) quiz.axes = axes;

  return { quiz, issues };
}

/* ============================================================================
   打分
   ========================================================================== */

/**
 * 答案可以是选项下标（`0..3`）；`null` / `undefined` / `-1` = 这题没答
 * （`QuizClient` 用 `-1` 表示未作答，这里和它保持同一套约定）。
 */
export type AxeAnswers = Array<number | string | null | undefined>;

export type AxeScore = {
  archetypeId: string;
  archetype: AxeArchetype | null;
  /** 胜出原型的原始总分。 */
  score: number;
  /** 同样这些题、全部选最重的那一项时的分数（未作答的题不计入分母）。 */
  maxScore: number;
  /** 1–97，封顶 `MATCH_PCT_CAP`。 */
  matchPct: number;
  /** 平局时并列的全部原型 id（含自己），按声明顺序。 */
  tied: string[];
  /** 每个原型的总分。 */
  tally: Record<string, number>;
  answered: number;
  missing: number;
};

/** 百分比换算的唯一实现：四舍五入后夹到 1–97。 */
export function axeMatchPct(score: number, maxScore: number): number {
  if (!Number.isFinite(score) || !Number.isFinite(maxScore) || maxScore <= 0) return 1;
  const raw = Math.round((score / maxScore) * 100);
  return Math.max(1, Math.min(MATCH_PCT_CAP, raw));
}

/**
 * 每个原型在「每题都选该列最重的那一项」时的满分。
 *
 * 独立于答案：用来判断「这一列是不是根本加不到分」，也给结果页的分布条当分母。
 */
export function axeMaxScores(quiz: AxeQuiz): Record<string, number> {
  const out: Record<string, number> = {};
  for (let i = 0; i < quiz.archetypes.length; i += 1) out[quiz.archetypes[i].id] = 0;

  for (let qi = 0; qi < quiz.questions.length; qi += 1) {
    const options = quiz.questions[qi].options;
    for (let ai = 0; ai < quiz.archetypes.length; ai += 1) {
      const id = quiz.archetypes[ai].id;
      let best = 0;
      for (let oi = 0; oi < options.length; oi += 1) {
        const w = toWeight(options[oi].weights[id]);
        if (w > best) best = w;
      }
      out[id] += best;
    }
  }
  return out;
}

/**
 * 按原型轴打分。
 *
 * 与后台 `enumerateAxe()` 共用仲裁规则，所以「用户实际抽到的结果」和
 * 「后台枚举出来的分布」永远对得上 —— 这也是发布前检查有意义的前提。
 *
 * 没答的题不计入分母（作答中途退出也能出结果，`matchPct` 不会因此掉到 0）。
 */
export function scoreByArchetype(quiz: AxeQuiz, answers: AxeAnswers): AxeScore | null {
  const cols: string[] = [];
  for (let i = 0; i < quiz.archetypes.length; i += 1) cols.push(quiz.archetypes[i].id);
  if (!cols.length) return null;

  const tally: Record<string, number> = {};
  for (let i = 0; i < cols.length; i += 1) tally[cols[i]] = 0;

  let maxScore = 0;
  let answered = 0;
  let missing = 0;

  for (let qi = 0; qi < quiz.questions.length; qi += 1) {
    const question = quiz.questions[qi];
    const answer = answers[qi];

    let hit: AxeOption | null = null;
    if (typeof answer === "number") hit = question.options[answer] || null;
    else if (typeof answer === "string") {
      for (let oi = 0; oi < question.options.length; oi += 1) {
        if (question.options[oi].id === answer) {
          hit = question.options[oi];
          break;
        }
      }
    }

    if (!hit) {
      missing += 1;
      continue;
    }

    answered += 1;
    for (let ci = 0; ci < cols.length; ci += 1) {
      tally[cols[ci]] += toWeight(hit.weights[cols[ci]]);
    }

    // 分母只算**已作答**的题：中途退出的用户不该在票根上看到 3%。
    let best = 0;
    for (let oi = 0; oi < question.options.length; oi += 1) {
      const option = question.options[oi];
      for (let ci = 0; ci < cols.length; ci += 1) {
        const w = toWeight(option.weights[cols[ci]]);
        if (w > best) best = w;
      }
    }
    maxScore += best;
  }

  // 仲裁① + ②：最高分胜，平局保留声明顺序（`winners[0]` 即胜者）。
  let top = -Infinity;
  const winners: string[] = [];
  for (let ci = 0; ci < cols.length; ci += 1) {
    const value = tally[cols[ci]];
    if (value > top) {
      top = value;
      winners.length = 0;
      winners.push(cols[ci]);
    } else if (value === top) {
      winners.push(cols[ci]);
    }
  }

  const winner = winners[0];
  let archetype: AxeArchetype | null = null;
  for (let i = 0; i < quiz.archetypes.length; i += 1) {
    if (quiz.archetypes[i].id === winner) {
      archetype = quiz.archetypes[i];
      break;
    }
  }

  return {
    archetypeId: winner,
    archetype,
    score: tally[winner] ?? 0,
    maxScore,
    matchPct: axeMatchPct(tally[winner] ?? 0, maxScore),
    tied: winners,
    tally,
    answered,
    missing,
  };
}
