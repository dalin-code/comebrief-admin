/**
 * 测验（quizzes）的领域逻辑 —— 规范化 + 打分。
 *
 * 为什么必须单独抽一层，而不是留在组件里：
 *
 * 线上 22 个测验的 `raw_data` 实测存在**两套互不兼容的口径**，
 * 旧实现在两个地方静默失效，页面上看不出任何报错：
 *
 *   1. 结果项字段分裂（实测 84 个现代 + 3 个旧式，无一兼有）：
 *
 *        现代  { title, min_score, max_score, description }
 *        旧式  { badge, range: [min, max], summary, image_url, badge_zh, … }
 *
 *      「Are You a Corporate Sheep?」整篇用的是旧式。旧代码读
 *      `matched.title` → `undefined`（标题渲染成空白），读
 *      `r.min_score` / `r.max_score` → 两者都是 `undefined`，
 *      于是 `find()` 必然失败、回退到 `resultsMap[0]`：
 *      **无论怎么答，所有人都拿到同一个结果**。全程无报错。
 *
 *   2. 区间覆盖不到可达分数（实测 1 篇）：
 *      「What Is Your Actual 2026 Cyber Sports Persona」每题每个选项都是 3 分，
 *      总分恒为 24，而结果区间只写到 `[15,20]`。
 *      没有任何区间能命中 24 —— 旧代码同样回退到 `results[0]`。
 *
 * 顺带修掉的第三个坑：`quizzes.questions_count` 这一列实测有 3/22 行是 `0`
 * （真实题数是 8/10/8）。前台此前直接展示该列，列表与元信息里会出现
 * 「0 Questions」。**题数一律以 `raw_data.questions.length` 为准。**
 *
 * 因此这里统一做三件事：把两套口径归一、用「就近匹配」替代「拿第一个兜底」、
 * 由真实题数派生出题数。
 *
 * 2026-11-06 增补 —— 第三套模型 `model: 'axes'`（原型权重矩阵）。它**不在**
 * 本文件里算（见 `lib/quiz-axes.ts`），但必须在这里被认出来：否则 `results`
 * 为空、每个选项 0 分，页面不报错却永远只印「No result defined」，和上面
 * 第 1 条事故一模一样。`parseQuiz()` 认模型，`scoreQuiz()` 分叉，
 * 旧的两套一行不动。
 */

import {
  parseAuthoredProfile,
  type AuthoredProfile,
} from "./quiz-profile";
import {
  AXE_MODEL,
  normalizeAxeQuiz,
  scoreByArchetype,
  type AxeArchetype,
  type AxeAxes,
  type AxeQuiz,
  type AxeScore,
  type AxeWeights,
} from "./quiz-axes";

/**
 * 打分模型。
 *
 * `score` / `personality` 是历史遗留的两套（实测并存），`axes` 是 2026-11-06
 * 新增的原型矩阵。三者**互不兼容**，所以模型名必须显式读出来，而不是「有
 * results 就按区间、有 tag 就按 tag」地猜 —— 猜错的表现是「不算报错，但每个
 * 人都拿到同一个结果」，线上已经踩过一次。
 */
export type QuizModel = "score" | "personality" | "axes";

/** 选项。`tag` 线上取值是 `""` / `"A"` / `"Purist"` / `"TikToker"` … —— 不是选项字母，别拿来当 A/B/C/D 渲染。 */
export type QuizOption = {
  id?: string;
  text: string;
  /** 该选项的分值。 */
  score: number;
  /**
   * 人格分组标签。空串 / 单个字母（`"A"`）都表示**这一题没有分组信息**。
   *
   * 这是结果页「Stats」唯一的真实数据来源（见 `lib/quiz-result.ts`），
   * 之前被 `parseQuiz` 丢掉了 —— 丢掉之后只剩 `score`，任何「你是 X% 的
   * Purist」都只能靠编。
   */
  tag: string;
  /**
   * `model: "axes"` 卷的权重表（`{ sarcastic: 3, observer: 1 }`）。别的模型为
   * `undefined`，旧路径一个字节都不读它 —— 这也是「axes 分支不影响旧卷」的
   * 结构性保证，而不是靠约定。
   */
  weights?: AxeWeights;
  /**
   * `model: "axes"` 卷的选项能量 1–3（结果页三块仪表的 `Intensity`）。
   * 别的模型 / 作者没写时为 `undefined` —— 「没量过」不等于「中等」。
   */
  intensity?: number;
  /** 「多数人不会那么选」的那一档（结果页 `Bold picks`）。没写为 `undefined`。 */
  bold?: boolean;
};

/** 题目。`weight` 线上可能是 `1` 也可能是 `undefined`，一律兜底为 1。 */
export type QuizQuestion = {
  id?: string;
  title: string;
  weight: number;
  options: QuizOption[];
  /**
   * axes 卷的场景标签（`"Monday, 9:03 AM"`）。其它模型为 `undefined`。
   *
   * **前台故意不渲染它**：`scene` 是编辑器的行标签（Sass 的选题矩阵按它分行、
   * 体检报告按它报「这题只喂到 1 个原型」），不是给答题人看的眉题。作者写的
   * 值是叙事化的，误当眉题印出来会让答题页多出一行没人要的字。这里解析它，
   * 只是为了让 `parseQuiz` 不丢字段、日后要改成眉题时数据还在。
   */
  scene?: string;

};


/** 归一后的结果项。`min` / `max` 允许为 `null`（表示这一侧无界 / 缺失）。 */
export type QuizResult = {
  id?: string;
  title: string;
  description: string;
  image: string;
  min: number | null;
  max: number | null;
  /**
   * 作者撰写的结果档案（stats / powers / 配对 / 金句 / 姿态）。
   *
   * `null` 表示这条结果一个字都没写 —— 结果页会整段交给派生层，而不是渲染
   * 一排空卡片。解析细节见 `lib/quiz-profile.ts`。
   */
  profile: AuthoredProfile | null;
};

export type QuizData = {
  /** 读到的是哪套打分。`axes` 走 `lib/quiz-axes.ts`，其余走本文件的区间路径。 */
  model: QuizModel;
  questions: QuizQuestion[];
  /** `axes` 卷没有 `results`（结果是原型），所以这里恒为空数组。 */
  results: QuizResult[];
  /** `axes` 卷的原型声明；其它模型为空数组。 */
  archetypes: AxeArchetype[];
  /**
   * 两条轴的四端标签（答案地图的轴名）。只有作者写全了才有值 —— 缺了地图不渲染。
   * 其它模型恒为 `undefined`。
   */
  axes?: AxeAxes;
};


/** 把任意值转成有限数字，否则返回 `null`（区分「0」与「没有值」）。 */
function numOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** 取第一个非空字符串。 */
function firstText(...values: unknown[]): string {
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    if (typeof v === "string" && v.trim()) return v;
  }
  return "";
}

/**
 * 归一结果项区间：优先现代字段 `min_score` / `max_score`，退回旧式 `range: [min, max]`。
 *
 * 只写了下界就当作上界无界，反之亦然 —— 比「整条丢弃」更接近作者原意。
 */
function normalizeRange(raw: any): { min: number | null; max: number | null } {
  let min = numOrNull(raw?.min_score);
  let max = numOrNull(raw?.max_score);

  if (min === null && max === null && Array.isArray(raw?.range) && raw.range.length >= 2) {
    min = numOrNull(raw.range[0]);
    max = numOrNull(raw.range[1]);
  }

  // 倒置区间（min > max）按交换处理，避免把作者笔误变成「永不命中」。
  if (min !== null && max !== null && min > max) return { min: max, max: min };
  return { min, max };
}

/**
 * 把 `quizzes.raw_data` 归一成领域模型。
 *
 * 对残缺数据是「尽力而为」而不是抛异常：宁可少一个结果项，也不能让整个
 * 测验页 500 —— 前台是面向访客和爬虫的。
 */
export function parseQuiz(raw: any): QuizData {
  // axes 卷先走自己的适配层：它的题目没有 `score` / `tag`，只有权重表。
  // 若这里不先接住，下面的旧解析会给每个选项打 0 分、`results` 为空，
  // 结果页就会印出「No result defined」—— 不报错，但整篇废掉。
  const axe = normalizeAxeQuiz(raw);
  if (axe) {
    const axeQuestions: QuizQuestion[] = axe.quiz.questions.map((q) => ({
      id: q.id,
      title: q.title,
      // 权重不参与 `score` 路径（分母/总分由 `scoreByArchetype` 现算），
      // 但 `weight` 字段仍要给个值：`QuizQuestion` 是共用形状。
      weight: 1,
      scene: q.scene,
      options: q.options.map((o) => ({
        id: o.id,
        text: o.text,
        score: 0,
        tag: "",
        weights: o.weights,
        // 两格原样带上：结果页的 Intensity / Bold picks 只能从**真实选择**算，
        // 少了它们就只能退回「按权重编一个数」——那是假数据。
        intensity: o.intensity,
        bold: o.bold,
      })),
    }));

    const axeData: QuizData = {
      model: AXE_MODEL,
      questions: axeQuestions,
      results: [],
      archetypes: axe.quiz.archetypes,
    };
    if (axe.quiz.axes) axeData.axes = axe.quiz.axes;
    return axeData;
  }

  const rawQuestions = Array.isArray(raw?.questions) ? raw.questions : [];
  const rawResults = Array.isArray(raw?.results) ? raw.results : [];

  const questions: QuizQuestion[] = rawQuestions.map((q: any) => ({
    id: typeof q?.id === "string" ? q.id : undefined,
    title: firstText(q?.title, q?.question, q?.text),
    // `|| 1` 同时兜住 undefined / NaN / 0：权重 0 会让整题失去意义。
    weight: numOrNull(q?.weight) || 1,
    options: (Array.isArray(q?.options) ? q.options : [])
      .filter((o: any) => firstText(o?.text, o?.label, o?.title))
      .map((o: any) => ({
        id: typeof o?.id === "string" ? o.id : undefined,
        text: firstText(o?.text, o?.label, o?.title),
        score: numOrNull(o?.score) || 0,
        // `tag` 可能不是字符串（见过 `null` / 数字），一律归成去空白的字符串；
        // 语义上的「有没有分组信息」由结果页判断，这里只负责别丢数据。
        tag: typeof o?.tag === "string" ? o.tag.trim() : "",
      })),
  }));

  const results: QuizResult[] = rawResults.map((r: any) => {
    const { min, max } = normalizeRange(r);
    return {
      id: typeof r?.id === "string" ? r.id : undefined,
      // 旧式口径没有 `title`，人格名放在 `badge`（`badge_en` 是它的英文别名）。
      title: firstText(r?.title, r?.badge, r?.badge_en),
      description: firstText(r?.description, r?.summary, r?.summary_en),
      image: firstText(r?.image_url),
      min,
      max,
      profile: parseAuthoredProfile(r),
    };
  });

  return {
    // 只有这两套旧模型：`personality` 靠 tag，其余（含未标 model 的 21 篇）
    // 都是区间卷。**不猜 axes** —— 它必须显式声明，否则权重表会被忽略。
    model: raw?.model === "personality" ? "personality" : "score",
    questions,
    results,
    archetypes: [],
  };
}

/** 真实题数 —— `questions_count` 列不可信（实测 3/22 行为 0），一律从 `raw_data` 数。 */
export function questionCount(raw: any): number {
  const questions = raw?.questions;
  return Array.isArray(questions) ? questions.length : 0;
}

/**
 * 一个 `quizzes` 行对象上的真实题数。
 *
 * 凡是「查得到 raw_data」的地方都该用它，而不是直接读 `questions_count` 列 ——
 * 那一列实测有 3/22 行是 0（真实题数是 8/10/8），页面会出现「0 questions」。
 * 只有在 raw_data 没被查出来时才退回那一列，且仍可能是错的，所以调用方
 * 最好确认自己确实取了 raw_data（`select("*")` 或者显式列上 raw_data）。
 */
export function quizQuestionCount(
  quiz: { raw_data?: unknown; questions_count?: number | string | null } | null | undefined
): number {
  const exact = questionCount(quiz?.raw_data);
  if (exact > 0) return exact;
  return Number(quiz?.questions_count) || 0;
}

export type QuizOutcome = {
  /** 走的是哪套打分，结果页据此决定渲染「人格」还是「原型」的那套版式。 */
  model: QuizModel;
  /** 累加得分（已乘题目权重）。 */
  score: number;
  /** 全部选最低分选项时的得分。 */
  minPossible: number;
  /** 全部选最高分选项时的得分。 */
  maxPossible: number;
  /** 得分在可达区间里的位置，0-100 的整数，用于分数环。 */
  percent: number;
  /** 命中的结果项；一个结果项都没有时为 `null`。axes 卷恒为 `null`。 */
  result: QuizResult | null;
  /** 已作答的题数。 */
  answered: number;
  total: number;
  /**
   * axes 卷的完整打分（原型、别名次、平局名单、每个原型的总分）。
   *
   * 非 axes 卷恒为 `null` —— **不要**用 `model` 之外的信号猜它有没有值，
   * 直接判空即可。结果页的分布条只读这里，不从 `tally` 反推自己的算法。
   */
  archetype: AxeScore | null;
};

/**
 * axes 卷的打分。
 *
 * 把 `QuizData` 的共用形状还原成 `AxeQuiz`：`lib/quiz-axes.ts` 不认识
 * `QuizQuestion`，也不想认识 —— 它只依赖自己的 `weights` 表。
 *
 * 返回值仍是一个 `QuizOutcome`（而不是 `AxeScore`），这样调用方不必分叉：
 * 分数环、票根、海报都继续读 `percent` / `score` / `maxPossible`。只是
 * `result` 为 `null`，人格那一套改读 `archetype`。
 *
 * 三者与 `AxeScore` 的对应关系（**这是唯一一处映射，改这里就够了**）：
 *
 *   percent      ← matchPct（已封顶 1–97，不再二次换算）
 *   score        ← 胜出原型的原始总分
 *   maxPossible  ← 已答题的满分（票根上的 `12 / 24 PTS`）
 */
function scoreAxesQuiz(data: QuizData, answers: Array<number | null | undefined>): QuizOutcome {
  const axeQuiz: AxeQuiz = {
    model: AXE_MODEL,
    archetypes: data.archetypes,
    questions: data.questions.map((q) => ({
      id: q.id,
      scene: q.scene,
      title: q.title,
      options: q.options.map((o) => ({ id: o.id, text: o.text, weights: o.weights ?? {} })),
    })),
  };

  const axe = scoreByArchetype(axeQuiz, answers);

  // 一个原型都没声明：没有结果可落点，交给结果页的兜底文案。
  // 注意 `percent` 给 0 而不是 1 —— 这里连分数都没有，画 1% 会是假信息。
  if (!axe) {
    return {
      model: AXE_MODEL,
      score: 0,
      minPossible: 0,
      maxPossible: 0,
      percent: 0,
      result: null,
      answered: 0,
      total: data.questions.length,
      archetype: null,
    };
  }

  return {
    model: AXE_MODEL,
    score: axe.score,
    minPossible: 0,
    maxPossible: axe.maxScore,
    percent: axe.matchPct,
    result: null,
    answered: axe.answered,
    total: data.questions.length,
    archetype: axe,
  };
}


/** 区间的「距离」：落在区间内为 0，否则为到最近边界的差。 */
function distanceTo(result: QuizResult, score: number): number {
  const min = result.min ?? Number.NEGATIVE_INFINITY;
  const max = result.max ?? Number.POSITIVE_INFINITY;
  if (score < min) return min - score;
  if (score > max) return score - max;
  return 0;
}

/** 该结果项是否具备可用于匹配的区间信息。两侧都缺失 = 只能当最后兜底。 */
function hasRange(result: QuizResult): boolean {
  return result.min !== null || result.max !== null;
}

/**
 * 挑选命中的结果项。
 *
 * 规则（按优先级）：
 *
 *   1. **命中区间**：取所有包含该分数的区间中「下界最高」的一个。
 *      线上存在区间重叠（如 `[0,5]` 与 `[5,10]` 都含 5），
 *      取更高的那档是确定性的、也符合「区间越高越极端」的编排习惯。
 *   2. **就近兜底**：没有任何区间命中时，取距离最近的一个，
 *      而不是旧实现的 `results[0]`。旧写法配上「区间覆盖不到可达分数」
 *      的数据，会把高分用户塞进最低档（实测 24 分被塞进 0-5 的结果）。
 *   3. 全部区间都缺失 → 取第一个。
 */
function pickResult(results: QuizResult[], score: number): QuizResult | null {
  if (!results.length) return null;

  const usable = results.filter(hasRange);
  if (!usable.length) return results[0];

  let best: QuizResult | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;

  for (let i = 0; i < usable.length; i += 1) {
    const candidate = usable[i];
    const distance = distanceTo(candidate, score);
    if (distance > bestDistance) continue;

    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
      continue;
    }

    // 距离相同：取下界更高的那档（区间重叠时的确定性仲裁）。
    const candidateMin = candidate.min ?? Number.POSITIVE_INFINITY;
    const bestMin = best?.min ?? Number.NEGATIVE_INFINITY;
    if (candidateMin > bestMin) best = candidate;
  }

  return best ?? results[0];
}

/**
 * 计算最终结果。
 *
 * @param data    已归一化的测验数据。
 * @param answers 每题选中的选项**下标**；未作答用 `-1` / `null` / `undefined`（视作 0 分）。
 *
 * `percent` 用「可达分数区间」而不是结果区间来算：结果区间线上有重叠、
 * 有缺口、甚至有整个测验覆盖不到可达上限的情况，用它当分母会让分数环
 * 既不准也不稳定。可达区间由题目本身严格推出，永远正确。
 */
export function scoreQuiz(data: QuizData, answers: Array<number | null | undefined>): QuizOutcome {
  // axes 卷的仲裁是「最高分原型胜」，和下面的区间落点没有任何共同前提
  // （它根本没有 results）。所以这里是**分叉**而不是在区间逻辑里加 if：
  // 旧路径一行不改，改坏它的可能性为零。
  if (data.model === AXE_MODEL) return scoreAxesQuiz(data, answers);

  const { questions, results } = data;

  let score = 0;
  let minPossible = 0;
  let maxPossible = 0;
  let answered = 0;

  for (let i = 0; i < questions.length; i += 1) {
    const question = questions[i];
    const scores = question.options.map((o) => o.score);

    if (scores.length) {
      minPossible += Math.min.apply(null, scores) * question.weight;
      maxPossible += Math.max.apply(null, scores) * question.weight;
    }

    const index = answers[i];
    if (typeof index === "number" && index >= 0 && index < question.options.length) {
      score += question.options[index].score * question.weight;
      answered += 1;
    }
  }

  const span = maxPossible - minPossible;
  const percent =
    span > 0
      ? Math.max(0, Math.min(100, Math.round(((score - minPossible) / span) * 100)))
      : // 所有选项同分（实测 1 篇：每题每个选项都是 3 分）→ 满分区间退化。
        // 此时「得分为正」就代表拿到了这题能给的最高分，记满分。
        score > 0
        ? 100
        : 0;

  return {
    model: data.model,
    score,
    minPossible,
    maxPossible,
    percent,
    result: pickResult(results, score),
    answered,
    total: questions.length,
    archetype: null,
  };
}

/**
 * 选项的键盘提示字符（数字键 1-9）。第 10 个及以后返回 `null` —— 不提示，
 * 以免暗示一个并不存在的快捷键。
 *
 * 线上每个测验的选项数实测为 3 或 4，远小于 9，所以不会有实际损失。
 */
export function optionKeyHint(index: number): string | null {
  return index >= 0 && index < 9 ? String(index + 1) : null;
}
