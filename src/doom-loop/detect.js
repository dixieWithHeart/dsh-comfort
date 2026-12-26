/**
 * 重复循环检测：纯函数，无 IO。
 *
 * 形态来自 1.6 万条真实思维链的校准：
 *   - 符号崩坏：破折号 / 括号被当成占位反复填充，最长一条连续填充 12144 字符
 *   - 低信息循环：短句在窗口内高频重复（"好。执行。"），单次重复 20-76 次
 *
 * 分两档输出：
 *   high  强信号（破折号 ≥800 / 括号 ≥200 / 短句高频+极短间隔）—— 实时预警只认这一档
 *   low   中信号（破折号 300-800 / 括号 60-200 / 连续标点 ≥weakPunctRun）—— 多为格式碎片或标点刷屏，只进报告
 *
 * 依据：阴性样本里破折号 300-800 的多为技术描述中的插入语，
 * 而真循环的破折号是 1197-12144 字符的连续填充。
 */

/** 连续破折号填充：`——**——**` 之类，长度按字符计。 */
const DASH_RUN = /(?:——\*{0,2}\s*){3,}/g
/** 连续左括号嵌套：`（（（（`。 */
const PAREN_RUN = /（{4,}/g
/** 连续同一标点（感叹号 / 问号）刷屏：`!!!!`、`？？？`。只作弱信号，阈值见 weakPunctRun。 */
const PUNCT_RUN = /([!！?？])\1+/g
/** 句子切分。 */
const SENT_SPLIT = /[。！？!?；;\n]+/
/** 视为“无信息短句”的长度范围。单字中文也计入（"好。执行。" 是典型空转）。 */
const SHORT_MIN = 1
const SHORT_MAX = 10
/** 短句至少要含一个汉字或两个字母，排除 "1." "**" "：" 这类碎片。 */
const WORDLIKE = /[\u4e00-\u9fa5]|[A-Za-z]{2,}/
/** 局部窗口：循环往往只占一段，全文占比会被前后正常内容稀释。 */
const WINDOW_CHARS = 800
const WINDOW_STEP = 400

/**
 * n-gram 重复：任意 3-40 字符单元连续重复。
 *
 * 旧模型只认“全角标点切出的短句”与“全角符号连打”，`Hmm: hmm: …` 这类
 * 拉丁字母 token 退化会被当成一条超长短句，整段漏报。n-gram 不依赖分隔符，
 * 作为独立强信号补上这块盲区。
 */
const NGRAM_UNIT_MIN = 3
const NGRAM_UNIT_MAX = 40
const NGRAM_MIN_REPEATS = 8
const NGRAM_MIN_SPAN = 160
/** 单次扫描上限：报告侧可能有数兆字符，只扫尾部窗口，避免全量朴素扫描。 */
const NGRAM_SCAN_CHARS = 8000
const NGRAM_SCAN_STEP = 7600
/** 单元必须含文字或数字；纯符号连打由 DASH_RUN / PAREN_RUN / PUNCT_RUN 负责。 */
const NGRAM_WORDLIKE = /[\p{L}\p{N}]/u

/**
 * 单个窗口内的重复短句统计。
 * minGap 是同一短句相邻两次出现的最小字符距离：卡死循环时它只有几个字符，
 * 列表推进时每项之间隔着正文，因而明显更大。
 * @param {string} chunk
 */
function ratioOf (chunk) {
  const positions = new Map()
  let cursor = 0
  for (const raw of chunk.split(SENT_SPLIT)) {
    const start = cursor
    cursor += raw.length + 1
    const s = raw.trim()
    if (s.length < SHORT_MIN || s.length > SHORT_MAX) continue
    if (!WORDLIKE.test(s)) continue
    if (!positions.has(s)) positions.set(s, [])
    positions.get(s).push(start)
  }

  let repeated = 0
  let worstCount = 0
  let worstSentence = ''
  let minGap = Infinity
  for (const [s, list] of positions) {
    if (list.length < 3) continue
    repeated += s.length * list.length
    if (list.length > worstCount) {
      worstCount = list.length
      worstSentence = s
    }
    for (let i = 1; i < list.length; i++) {
      const gap = list[i] - list[i - 1]
      if (gap < minGap) minGap = gap
    }
  }
  return {
    repeated,
    worstCount,
    worstSentence,
    minGap: Number.isFinite(minGap) ? minGap : 0,
    ratio: chunk.length ? repeated / chunk.length : 0
  }
}

/**
 * 在一个窗口内找最长的连续 n-gram 重复。
 * @param {string} chunk
 * @param {number} unitMin
 * @param {number} unitMax
 * @param {number} minRepeats
 * @param {number} minSpan
 * @returns {{span:number, unit:string, count:number, index:number}}
 */
function ngramRunInChunk (chunk, unitMin, unitMax, minRepeats, minSpan) {
  let best = { span: 0, unit: '', count: 0, index: 0 }
  if (chunk.length < unitMin * minRepeats) return best

  // 用 3 字符种子做哈希，只追踪“同一 hash 连续等距出现”的候选。
  // 单元长度就是相邻出现的距离；正常文本里同一 3-gram 的距离不固定，
  // run 很快重置，只有真正的重复段能累积到阈值。
  const seen = new Map()
  for (let i = 0; i + 3 <= chunk.length; i++) {
    const h = (chunk.charCodeAt(i) << 16) ^ (chunk.charCodeAt(i + 1) << 8) ^ chunk.charCodeAt(i + 2)
    const st = seen.get(h)
    if (st === undefined) {
      seen.set(h, { last: i, run: 1, step: 0, start: i })
      continue
    }
    const d = i - st.last
    if (st.run >= 2 && d === st.step && d >= unitMin && d <= unitMax) {
      st.run++
    } else {
      st.run = 2
      st.step = d
      st.start = st.last
    }
    st.last = i
    if (st.run < minRepeats || st.step < unitMin || st.step > unitMax) continue
    // 重复段总跨度 = 次数 × 单元长度（不是只算种子 3 字符）
    const span = st.run * st.step
    if (span < minSpan || span <= best.span) continue
    const unit = chunk.slice(st.start, st.start + st.step)
    // 哈希碰撞防护：首两段必须逐字符相同，且单元要含文字或数字
    if (!NGRAM_WORDLIKE.test(unit)) continue
    if (!chunk.startsWith(unit, st.start + st.step)) continue
    if (!chunk.startsWith(unit, st.start + 2 * st.step)) continue
    best = { span, unit, count: st.run, index: st.start }
  }
  return best
}

/**
 * 扫一段文本里的连续 n-gram 重复，只取跨度最大的一段。
 * 超长文本按窗口分段，段间留出足量重叠，避免重复段被边界切断。
 * @param {string} text
 * @param {object} [limits]
 * @returns {{span:number, unit:string, count:number, index:number}}
 */
export function ngramRun (text, limits = {}) {
  const src = typeof text === 'string' ? text : ''
  const unitMin = Number(limits.ngramUnitMin) > 0 ? Number(limits.ngramUnitMin) : NGRAM_UNIT_MIN
  const unitMax = Number(limits.ngramUnitMax) > 0 ? Number(limits.ngramUnitMax) : NGRAM_UNIT_MAX
  const minRepeats = Number(limits.ngramMinRepeats) > 0 ? Number(limits.ngramMinRepeats) : NGRAM_MIN_REPEATS
  const minSpan = Number(limits.ngramMinSpan) > 0 ? Number(limits.ngramMinSpan) : NGRAM_MIN_SPAN
  let best = { span: 0, unit: '', count: 0, index: 0 }
  if (src.length < unitMin * minRepeats) return best

  for (let offset = 0; offset < src.length; offset += NGRAM_SCAN_STEP) {
    const chunk = src.slice(offset, offset + NGRAM_SCAN_CHARS)
    const local = ngramRunInChunk(chunk, unitMin, unitMax, minRepeats, minSpan)
    if (local.span > best.span) best = { ...local, index: offset + local.index }
    if (offset + NGRAM_SCAN_CHARS >= src.length) break
  }
  return best
}

/** 把重复单元压成一行短文本，供 detail / 禁列表使用。 */
function previewUnit (unit) {
  const clean = String(unit).replace(/\s+/g, ' ').trim()
  return clean.length > 40 ? `${clean.slice(0, 40)}…` : clean
}

/**
 * @typedef {object} Findings
 * @property {boolean} collapsed 是否有任何信号（high 或 low）
 * @property {'high'|'low'|null} confidence 信号强度
 * @property {'symbol'|'loop'|null} kind 形态
 * @property {string} detail 触发说明（写入提醒与报告）
 * @property {object} stats 原始指标，供报告与测试使用
 */

/**
 * 测一条自然语言文本的循环指标。
 * @param {string} text 已剥离代码块的文本
 * @param {object} [limits] 可选，见 constants.js DEFAULTS；只用到 ngram* 覆盖项
 * @returns {Findings}
 */
export function measure (text, limits = {}) {
  const src = typeof text === 'string' ? text : ''
  const stats = {
    chars: src.length,
    maxDashRun: 0,
    maxParenRun: 0,
    maxPunctRun: 0,
    punctChar: '',
    worstSentence: '',
    worstCount: 0,
    repeatedShortChars: 0,
    shortRepeatRatio: 0,
    minRepeatGap: 0,
    maxNgramSpan: 0,
    ngramUnit: '',
    ngramCount: 0
  }
  if (!src) return { collapsed: false, confidence: null, kind: null, detail: '', stats }

  const ngram = ngramRun(src, limits)
  stats.maxNgramSpan = ngram.span
  stats.ngramUnit = ngram.unit
  stats.ngramCount = ngram.count

  for (const m of src.matchAll(DASH_RUN)) {
    if (m[0].length > stats.maxDashRun) stats.maxDashRun = m[0].length
  }
  for (const m of src.matchAll(PAREN_RUN)) {
    if (m[0].length > stats.maxParenRun) stats.maxParenRun = m[0].length
  }
  for (const m of src.matchAll(PUNCT_RUN)) {
    if (m[0].length > stats.maxPunctRun) {
      stats.maxPunctRun = m[0].length
      stats.punctChar = m[1]
    }
  }

  let best = { ratio: 0, worstCount: 0, worstSentence: '', repeated: 0, minGap: 0 }
  for (let i = 0; i < src.length; i += WINDOW_STEP) {
    const chunk = src.slice(i, i + WINDOW_CHARS)
    const current = ratioOf(chunk)
    const currentScore = current.minGap > 0 && current.minGap <= 20 ? current.worstCount : 0
    const bestScore = best.minGap > 0 && best.minGap <= 20 ? best.worstCount : 0
    if (currentScore > bestScore || (currentScore === bestScore && current.ratio > best.ratio)) best = current
    if (i + WINDOW_CHARS >= src.length) break
  }
  stats.worstSentence = best.worstSentence
  stats.worstCount = best.worstCount
  stats.repeatedShortChars = best.repeated
  stats.shortRepeatRatio = best.ratio
  stats.minRepeatGap = best.minGap

  return { collapsed: false, confidence: null, kind: null, detail: '', stats }
}

/**
 * 按阈值判定。分 high / low 两档，实时预警只认 high。
 * @param {string} text 已剥离代码块的文本
 * @param {object} limits 见 constants.js DEFAULTS
 * @returns {Findings}
 */
export function detect (text, limits) {
  const findings = measure(text, limits)
  const { stats } = findings
  const dashHigh = Number(limits?.maxDashRun) || 0
  const parenHigh = Number(limits?.maxParenRun) || 0
  const dashLow = Number(limits?.weakDashRun) || 0
  const parenLow = Number(limits?.weakParenRun) || 0
  const punctLow = Number(limits?.weakPunctRun) || 0
  const minCount = Number(limits?.shortSentenceRepeat) || 0
  const maxGap = Number(limits?.maxRepeatGap) || 0
  const ratio = Number(limits?.shortRepeatRatio) || 0
  const ngramRepeats = Number(limits?.ngramMinRepeats) > 0 ? Number(limits.ngramMinRepeats) : NGRAM_MIN_REPEATS
  const ngramSpan = Number(limits?.ngramMinSpan) > 0 ? Number(limits.ngramMinSpan) : NGRAM_MIN_SPAN

  // 强信号：极端符号填充
  if (dashHigh > 0 && stats.maxDashRun >= dashHigh) {
    return {
      ...findings,
      collapsed: true,
      confidence: 'high',
      kind: 'symbol',
      detail: `连续破折号填充 ${stats.maxDashRun} 字符（阈值 ${dashHigh}）`
    }
  }
  if (parenHigh > 0 && stats.maxParenRun >= parenHigh) {
    return {
      ...findings,
      collapsed: true,
      confidence: 'high',
      kind: 'symbol',
      detail: `连续括号嵌套 ${stats.maxParenRun} 字符（阈值 ${parenHigh}）`
    }
  }
  // 强信号：短句高频 + 极短间隔 + 足够占比
  if (maxGap > 0 && minCount > 0 &&
    stats.worstCount >= minCount &&
    stats.minRepeatGap > 0 && stats.minRepeatGap <= maxGap &&
    stats.shortRepeatRatio >= ratio) {
    return {
      ...findings,
      collapsed: true,
      confidence: 'high',
      kind: 'loop',
      detail: `短句“${stats.worstSentence}”重复 ${stats.worstCount} 次、间隔 ${stats.minRepeatGap} 字符（阈值：${minCount} 次 / ${maxGap} 字符 / 占比 ${(ratio * 100).toFixed(0)}%）`
    }
  }
  // 强信号：任意单元连续重复（token 级退化，不依赖标点切分）
  if (stats.ngramCount >= ngramRepeats && stats.maxNgramSpan >= ngramSpan) {
    return {
      ...findings,
      collapsed: true,
      confidence: 'high',
      kind: 'ngram',
      detail: `重复单元“${previewUnit(stats.ngramUnit)}”连续 ${stats.ngramCount} 次、跨度 ${stats.maxNgramSpan} 字符（阈值 ${ngramRepeats} 次 / ${ngramSpan} 字符）`
    }
  }
  // 中信号：符号填充但量级不够，只进报告
  if (dashLow > 0 && stats.maxDashRun >= dashLow) {
    return {
      ...findings,
      collapsed: true,
      confidence: 'low',
      kind: 'symbol',
      detail: `破折号碎片 ${stats.maxDashRun} 字符（疑似格式碎片，未达强阈值 ${dashHigh}）`
    }
  }
  if (parenLow > 0 && stats.maxParenRun >= parenLow) {
    return {
      ...findings,
      collapsed: true,
      confidence: 'low',
      kind: 'symbol',
      detail: `括号嵌套 ${stats.maxParenRun} 字符（疑似，未达强阈值 ${parenHigh}）`
    }
  }
  // 中信号：标点刷屏（感叹号 / 问号连打）。只有长度、没有语义，单独成一类，不参与实时提醒。
  if (punctLow > 0 && stats.maxPunctRun >= punctLow) {
    return {
      ...findings,
      collapsed: true,
      confidence: 'low',
      kind: 'punct',
      detail: `连续“${stats.punctChar}”${stats.maxPunctRun} 个（疑似标点刷屏，阈值 ${punctLow}）`
    }
  }
  return findings
}

/**
 * 定位循环起点，供截断与摘录使用。
 * symbol：最长连续填充的起点；loop：同一句连续三次密集出现的起点。
 *
 * from 是搜索起点（原文偏移）：检测在剥离代码后的尾部窗口上做，
 * 定位必须在原文的同一尾部窗口里找，否则同一句在文章开头出现过时会被误剪。
 *
 * @param {string} text 原文（不剥离代码）
 * @param {Findings} finding
 * @param {number} [from] 搜索起点，默认 0
 * @returns {number} 保留 text.slice(0, cut)
 */
export function cutIndex (text, finding, from = 0) {
  const src = typeof text === 'string' ? text : ''
  if (!src) return 0
  const start = Math.max(0, Math.min(Number(from) || 0, src.length))
  const stats = finding && finding.stats ? finding.stats : measure(src).stats
  const sub = src.slice(start)

  if (finding && finding.kind === 'symbol') {
    let best = { len: 0, index: 0 }
    for (const m of sub.matchAll(DASH_RUN)) {
      if (m[0].length > best.len) best = { len: m[0].length, index: m.index }
    }
    for (const m of sub.matchAll(PAREN_RUN)) {
      if (m[0].length > best.len) best = { len: m[0].length, index: m.index }
    }
    if (best.len > 0) return start + best.index
  }

  if (finding && finding.kind === 'ngram') {
    const best = ngramRun(sub)
    if (best.span > 0) return start + best.index
  }

  const sentence = stats.worstSentence
  if (!sentence) return Math.max(start, src.length - 200)
  const pos = sub.indexOf(sentence)
  if (pos < 0) return Math.max(start, src.length - 200)
  let runStart = pos
  let prev = pos
  let run = 1
  for (;;) {
    const next = sub.indexOf(sentence, prev + sentence.length)
    if (next < 0) break
    if (next - prev <= 30) {
      run++
      if (run >= 3) return start + runStart
    } else {
      run = 1
      runStart = next
    }
    prev = next
  }
  return start + runStart
}

/**
 * 剥离代码块与行内代码：代码缩进和括号会污染重复度，必须先剔除。
 * 未闭合的围栏（流式输出中途、被截断）从围栏处截到末尾——否则后续正文会被当成代码或反之。
 * @param {string} text
 * @returns {string}
 */
export function stripCode (text) {
  if (typeof text !== 'string') return ''
  return text
    .replace(/```[\s\S]*?```/g, '\n')
    .replace(/```[\s\S]*$/g, '\n')
    .replace(/`[^`\n]{1,80}`/g, ' ')
}
