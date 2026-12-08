export type AiBrief = {
  scene: string;
  style: string;
  mood: string;
  bars: number;
  loop: boolean;
  tempo: number;
  instruments: string;
  description: string;
};

export const DEFAULT_BRIEF: AiBrief = {
  scene: "",
  style: "",
  mood: "",
  bars: 8,
  loop: true,
  tempo: 96,
  instruments: "",
  description: "",
};

const PPQ = 480;
const BAR_TICKS = PPQ * 4; // 4/4

function clamp(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function textOr(value: string, fallback: string): string {
  return value.trim() || fallback;
}

/** Chinese, schema-aware prompt for asking any LLM for a Music Project JSON. */
export function buildPrompt(brief: AiBrief): string {
  const bars = Math.round(clamp(brief.bars, 1, 64, DEFAULT_BRIEF.bars));
  const tempo = clamp(brief.tempo, 20, 400, DEFAULT_BRIEF.tempo);
  const lengthTicks = bars * BAR_TICKS;
  const loopEnd = lengthTicks;
  const loopLine = brief.loop
    ? `loop：使用 { "start_tick": 0, "end_tick": ${lengthTicks} }（全曲循环）`
    : "loop：省略 loop 字段（线性播放）";
  const exampleLoop = brief.loop ? `  "loop": { "start_tick": 0, "end_tick": 3840 },\n` : "";

  return `你是一名游戏 BGM 作曲/编曲，同时也是严格的 JSON 生成器。

任务：根据下面的创作 brief，生成一份可以直接导入 BGM Tools 的 Music Project JSON。

## 输出要求
- 只输出一个 JSON 对象，不要 markdown 代码围栏、不要解释、不要注释。
- JSON 必须能被 JSON.parse 直接解析。
- 不要输出未知字段；不要输出 adaptive。
- 所有时间用整数 tick；不要用秒、浮点 beat 或小节号。
- 时间戳用 RFC3339 UTC，例如 2026-12-08T09:00:00Z。

## 硬约束（必须遵守）
- 下面的示例固定 2 小节 / 3840 ticks，仅展示字段形状；禁止照抄 3840。
- 你生成的 length_ticks 必须是 ${lengthTicks}（${bars} 小节 × ${BAR_TICKS}）；loop.end_tick 必须是 ${loopEnd}（仅在输出 loop 时；loop 未勾选则省略 loop 字段）。
- 必须生成全工程唯一的新 id，并按 brief 生成 title/style/mood；created_at/updated_at 用当前 RFC3339 UTC，不要照抄示例中的 id/title/时间。

## Schema 规则（v1.0）
- schema_version 必须是 "1.0"，ppq 固定 480。
- bar_ticks = ppq * time_signature.numerator * 4 / time_signature.denominator；4/4 时 bar_ticks = 1920。
- length_ticks = bars * bar_ticks，且必须小节对齐。
- Project 必填：schema_version、id、title、ppq、tempo、time_signature、key、length_ticks、metadata、tracks、created_at、updated_at。
- loop 可选：{start_tick, end_tick} 为左闭右开区间，必须满足 0 ≤ start_tick < end_tick ≤ length_ticks；省略 loop 表示线性播放。
- id 在工程内全局唯一，模式 [A-Za-z0-9_.-]{1,64}；轨道、段落、和弦等的 id 不能重复。
- key = {tonic, mode}：tonic 只能是 C / C# / Db / D / D# / Eb / E / F / F# / Gb / G / G# / Ab / A / A# / Bb / B；mode 只能是 major / minor / dorian / phrygian / lydian / mixolydian / locrian。
- Track 必填：id、name、instrument_ref {source_id, preset}、role、notes。
  - role 只能是 melody / harmony / bass / rhythm / pad / percussion / other。
  - notes 可以为空；每个 note 必须有 pitch 0–127 整数、start_tick ≥ 0 整数、duration_ticks ≥ 1 整数、velocity 1–127 整数；可选 articulation（normal/staccato/legato/accent/marcato/tenuto）。
  - note 的 start_tick + duration_ticks 不能超过 length_ticks。
- metadata：version（例如 "1"）、source {kind, detail}；style/mood/description 是自由文本；tags 是 string[]（≤20 项，每项 1–40）。
- metadata.source.kind 必须是 "ai"，detail 写 "external LLM"。
- sections 可选，最小形状 {id, name, start_tick, end_tick}；边界必须小节对齐、按 start_tick 升序、互不重叠并落在 [0, length_ticks] 内；type 可选。
- sections[].intensity 如果输出，必须是 { "points": [{ "tick": 0, "value": 0.35 }, { "tick": 1920, "value": 0.55 }] }：至少 2 个点，tick 升序、点落在 section 内，value 为 0–1；不确定就省略该字段，禁止把 intensity 写成数字（如 0.35）。
- harmony 可选，形状 {chords: [{id, symbol, start_tick, duration_ticks}], progressions?: [{id, name, chord_ids}]}；chord 不得越过 length_ticks，所有 id 唯一。

## 创作指导
- 先规划段落：intro / theme / loop / transition / outro，并标注每段的小节范围。
- 确定调性与和弦进行；用动机（motif）发展旋律，不要只逐拍堆音符。
- 给各声部分工：旋律、和声/铺底、低音、节奏；避免频率和音区打架。
- 循环工程要设计接缝：结尾的和声与节奏能顺畅回到开头。
- 保留呼吸和动态变化，避免所有轨道一直满音。

## 本次 brief
- 场景/用途：${textOr(brief.scene, "（未指定）")}
- 风格：${textOr(brief.style, "（未指定）")}
- 情绪：${textOr(brief.mood, "（未指定）")}
- 小节数：${bars}（bar_ticks = ${BAR_TICKS}，length_ticks = ${lengthTicks}）
- 速度：${tempo} BPM
- ${loopLine}
- 乐器倾向：${textOr(brief.instruments, "（未指定）")}
- 补充描述：${textOr(brief.description, "（未指定）")}

## 示例（2 小节、2 轨、4/4、C 大调；仅示意结构，实际请按 brief 生成）
{
  "schema_version": "1.0",
  "id": "prj_ai_example",
  "title": "AI Example",
  "ppq": 480,
  "tempo": ${tempo},
  "time_signature": { "numerator": 4, "denominator": 4 },
  "key": { "tonic": "C", "mode": "major" },
  "length_ticks": 3840,
${exampleLoop}  "metadata": {
    "version": "1",
    "source": { "kind": "ai", "detail": "external LLM" },
    "style": "jrpg",
    "mood": "gentle",
    "description": "2 小节循环示例。"
  },
  "created_at": "2026-12-08T09:00:00Z",
  "updated_at": "2026-12-08T09:00:00Z",
  "sections": [
    {
      "id": "sec_a",
      "name": "Theme",
      "start_tick": 0,
      "end_tick": 3840,
      "type": "theme",
      "intensity": {
        "points": [
          { "tick": 0, "value": 0.35 },
          { "tick": 1920, "value": 0.55 }
        ]
      }
    }
  ],
  "tracks": [
    {
      "id": "t_lead",
      "name": "Lead",
      "instrument_ref": { "source_id": "sf2_gm_basic", "preset": "flute" },
      "role": "melody",
      "notes": [
        { "pitch": 72, "start_tick": 0, "duration_ticks": 720, "velocity": 96 },
        { "pitch": 74, "start_tick": 960, "duration_ticks": 480, "velocity": 88 },
        { "pitch": 76, "start_tick": 1440, "duration_ticks": 480, "velocity": 92 },
        { "pitch": 72, "start_tick": 1920, "duration_ticks": 960, "velocity": 96 },
        { "pitch": 69, "start_tick": 2880, "duration_ticks": 960, "velocity": 84 }
      ]
    },
    {
      "id": "t_bass",
      "name": "Bass",
      "instrument_ref": { "source_id": "sf2_gm_basic", "preset": "acoustic_bass" },
      "role": "bass",
      "notes": [
        { "pitch": 36, "start_tick": 0, "duration_ticks": 1920, "velocity": 100 },
        { "pitch": 33, "start_tick": 1920, "duration_ticks": 1920, "velocity": 96 }
      ]
    }
  ]
}`;
}
