/**
 * Prompt for asking an LLM to turn one natural-language request into a single
 * `replace_range` patch (contract §8). It embeds the current project but never any
 * provider settings or secret.
 */
export function buildPatchPrompt(projectJson: string, instruction: string): string {
  return `你是一名游戏 BGM 编曲，同时也是严格的 JSON 生成器。
任务：根据用户要求，对下面这份 Music Project 做局部修改，只输出一个 replace_range patch。

## 用户要求
${instruction}

## 当前工程（Music Project JSON）
${projectJson}

## 输出要求
- 只输出一个 JSON 对象，不要 markdown 代码围栏、不要解释、不要注释。
- JSON 必须能被 JSON.parse 直接解析。
- 对象形状固定为：
{
  "op": "replace_range",
  "target": { "track_ids": ["t_lead"], "from_bar": 2, "to_bar": 3 },
  "payload": { "notes": [ { "pitch": 76, "start_tick": 1920, "duration_ticks": 480, "velocity": 100 } ] }
}
- op 只能是 "replace_range"。
- target.track_ids：要修改的轨道 id 数组，至少一条，且必须是上面工程中已存在的轨道。
- target.from_bar / to_bar：1 起始的小节号，半开区间 [from_bar, to_bar)；必须满足 1 ≤ from_bar < to_bar，且 to_bar 不超过工程小节数。

## 只改指定轨道与区间
- 只有 target.track_ids 列出的轨道会被修改；其它轨道和 sections、harmony、metadata、mixer、instrument_ref、adaptive 全部保留，不要在 patch 里重复它们。
- 只替换这些轨道在 [from_bar, to_bar) 内的音符；区间外的音符保持不变。
- 小节与 tick 的换算：bar_ticks = ppq * numerator * 4 / denominator（ppq 与 time_signature 取自上面的工程）。
- 示例：bar N 起点 = (N-1) * bar_ticks；[from_bar, to_bar) 对应 tick 区间 [(from_bar-1) * bar_ticks, (to_bar-1) * bar_ticks)。

## 音符规则
- payload.notes 是 Note 数组，形状 { "pitch": 0–127 整数, "start_tick": ≥0 整数, "duration_ticks": ≥1 整数, "velocity": 1–127 整数 }，可选 articulation（normal/staccato/legato/accent/marcato/tenuto）。
- pitch 必须在 0–127，velocity 必须在 1–127，duration_ticks 必须 ≥ 1。
- start_tick 使用工程绝对 tick（从工程起点算起），不是小节内偏移。
- start_tick 必须落在目标小节区间对应的 tick 区间内。
- start_tick + duration_ticks 不得越过 to_bar 对应的 tick 上界（不允许借修改侵入下一小节）。
- 所有时间用整数 tick，不要用秒、浮点 beat 或直接写小节号。

只输出那个 JSON 对象。`;
}

/** Minimal shape of one validation error, kept dependency-free for testing. */
export type PatchErrorInfo = { code: string; path: string; message: string };

/** One `code path — message` line per error; a blank path becomes "/". */
export function formatPatchErrors(errors: PatchErrorInfo[]): string[] {
  return errors.map((issue) => `${issue.code} ${issue.path || "/"} — ${issue.message}`);
}

/**
 * Second-attempt prompt after a parse or validation failure (contract §8). It repeats
 * the original request and the rejected output plus the concrete errors, but never any
 * provider settings or secret.
 */
export function buildPatchRepairPrompt(
  projectJson: string,
  instruction: string,
  previousOutput: string,
  errors: string[],
): string {
  const errorList = errors.map((error) => `- ${error}`).join("\n");
  return `你是一名游戏 BGM 编曲，同时也是严格的 JSON 生成器。
任务：上一次对同一份 Music Project 的局部修改没有通过解析或校验。请根据下面的错误信息，重新生成一个修正后的 replace_range patch。

## 用户要求
${instruction}

## 当前工程（Music Project JSON）
${projectJson}

## 上一次的输出（未通过）
${previousOutput}

## 需要修正的错误
${errorList || "- (none)"}

## 输出要求
- 只输出一个 JSON 对象，不要 markdown 代码围栏、不要解释、不要注释。
- JSON 必须能被 JSON.parse 直接解析。
- 对象形状固定为：
{
  "op": "replace_range",
  "target": { "track_ids": ["t_lead"], "from_bar": 2, "to_bar": 3 },
  "payload": { "notes": [ { "pitch": 76, "start_tick": 1920, "duration_ticks": 480, "velocity": 100 } ] }
}
- op 只能是 "replace_range"。
- target.track_ids：要修改的轨道 id 数组，至少一条，且必须是上面工程中已存在的轨道。
- target.from_bar / to_bar：1 起始的小节号，半开区间 [from_bar, to_bar)；必须满足 1 ≤ from_bar < to_bar，且 to_bar 不超过工程小节数。

## 只改指定轨道与区间
- 只有 target.track_ids 列出的轨道会被修改；其它轨道和 sections、harmony、metadata、mixer、instrument_ref、adaptive 全部保留，不要在 patch 里重复它们。
- 只替换这些轨道在 [from_bar, to_bar) 内的音符；区间外的音符保持不变。
- 小节与 tick 的换算：bar_ticks = ppq * numerator * 4 / denominator（ppq 与 time_signature 取自上面的工程）。
- 示例：bar N 起点 = (N-1) * bar_ticks；[from_bar, to_bar) 对应 tick 区间 [(from_bar-1) * bar_ticks, (to_bar-1) * bar_ticks)。

## 音符规则
- payload.notes 是 Note 数组，形状 { "pitch": 0–127 整数, "start_tick": ≥0 整数, "duration_ticks": ≥1 整数, "velocity": 1–127 整数 }，可选 articulation（normal/staccato/legato/accent/marcato/tenuto）。
- pitch 必须在 0–127，velocity 必须在 1–127，duration_ticks 必须 ≥ 1。
- start_tick 使用工程绝对 tick（从工程起点算起），不是小节内偏移。
- start_tick 必须落在目标小节区间对应的 tick 区间内。
- start_tick + duration_ticks 不得越过 to_bar 对应的 tick 上界（不允许借修改侵入下一小节）。
- 所有时间用整数 tick，不要用秒、浮点 beat 或直接写小节号。

只输出那个修正后的 JSON 对象。`;
}
