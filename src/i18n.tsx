import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

export type Language = "en" | "zh-Hans" | "zh-Hant";

export const LANGUAGES: readonly Language[] = ["en", "zh-Hans", "zh-Hant"];
export const LANGUAGE_STORAGE_KEY = "bgm-tools.ui.language";

const en = {
  language: "Language",
  subtitle: "AI-assisted BGM workspace",
  loadDemo: "Load demo",
  openJson: "Open JSON",
  undo: "Undo",
  redo: "Redo",
  validate: "Validate",
  saveJson: "Save JSON",
  exportWav: "Export WAV",
  exportStems: "Export Stems",
  exportMidi: "Export MIDI",
  exporting: "Exporting…",
  exportWavTitle: "WAV export uses current mute/solo/volume; pan is not applied in v1.",
  exportStemsTitle:
    "Ungrouped stems keep unit track gain and put mixer gain in the manifest default_volume (apply once). Grouped stems (track.stem_id) bake each track's gain into the WAV and use default_volume = 1.0. Stems ignore mute/solo and the current session mix. Import the adaptive manifest in Godot.",
  exportMidiTitle:
    "MIDI writes the score only: all tracks, channel 0, loop and section markers. Mute/solo/volume and pan are not applied.",
  unsavedChanges: "Unsaved changes",
  manifestLabel: "Manifest: ",
  stemsLabel: "Stems: ",
  downloadFile: "Download {name}",
  browserNotice: "Browser preview: validation runs in the desktop app.",
  pages: "Pages",
  aiNotice: "AI modification applied: {summary} · {warnings} warning(s).",
  dismiss: "Dismiss",

  tabEdit: "Edit",
  tabAiCreate: "AI Create",
  tabAiModify: "AI Modify",
  tabSounds: "Sounds",
  tabVersions: "Versions",
  tabSettings: "Settings",
  tabProject: "Project",

  statusDemoLoaded: "Demo project loaded.",
  statusLoaded: "Loaded {name}.",
  statusReadFailed: "Could not read file: {error}",
  statusOpenCanceled: "Open canceled.",
  statusOpenFailed: "Could not open file: {error}",
  statusAiProjectLoaded: "AI project loaded.",
  statusAiModificationApplied: "AI modification applied.",
  statusVersionRestored: "Version restored.",
  statusEditRejected: "Cannot apply edit: project JSON must be an object.",
  statusProjectEdited: "Project edited.",
  statusUndidEdit: "Undid edit.",
  statusRedidEdit: "Redid edit.",
  statusValidateDesktopOnly: "Validation runs in the desktop app.",
  statusProjectValid: "Project is valid.",
  statusProjectHasErrors: "Project has errors; nothing was saved.",
  statusValidationFailed: "Validation failed: {error}",
  statusCannotSave: "Cannot save: project JSON must be a JSON object.",
  statusDownloadStarted: "Download started.",
  statusSaveCanceled: "Save canceled.",
  statusSaved: "Saved {path}.",
  statusSaveFailed: "Save failed: {error}",
  statusChooseExportDir: "Choose an export folder…",
  statusExportCanceled: "Export canceled.",
  statusRendering: "Rendering…",
  statusExportedToDir: "Exported {files} to {dir}.",
  statusExported: "Exported {files}.",
  statusExportFailed: "Export failed: {error}",
  statusRenderingStems: "Rendering stems…",
  statusRenderingStemsProgress: "Rendering stems {done}/{total}…",
  statusStemsExportedToDir: "Exported {manifest} + {count} stem(s) to {dir}.",
  statusStemsExported: "Exported {manifest} + {count} stem(s).",

  projectHeading: "Project",
  cannotReadProject: "Cannot read project: {error}",
  factsTempo: "Tempo",
  factsTimeSignature: "Time signature",
  factsKey: "Key",
  factsLength: "Length",
  factsLoop: "Loop",
  factsTracks: "Tracks",
  ticksCount: "{count} ticks",
  barsCount: "{count} bars",
  notesCount: "{count} notes",
  factsLinear: "linear",
  colTrack: "Track",
  colRole: "Role",
  colInstrument: "Instrument",
  colNotes: "Notes",
  colMixer: "Mixer",
  mixerDefault: "default",
  mixerPan: "pan {value}",

  validationHeading: "Validation",
  validationPrompt: "Press Validate to check the current JSON.",
  validProject: "Valid project",
  errorCount: "{count} error(s)",
  warningCount: "{count} warning(s)",
  errorsHeading: "Errors",
  warningsHeading: "Warnings",
  rawJson: "Raw JSON",

  aiProviderHeading: "AI provider",
  baseUrl: "Base URL",
  model: "Model",
  apiKey: "API Key",
  apiFormat: "API Format",
  providerFormatOpenai: "OpenAI compatible",
  providerFormatAnthropic: "Anthropic",
  providerFormatGemini: "Google Gemini",
  providerStoredNote:
    "Applies to all AI features (AI Create and AI Modify). Stored only on this device. Desktop only.",

  aiCreateHeading: "AI Create",
  fieldScene: "Scene / use",
  fieldStyle: "Style",
  fieldMood: "Mood",
  fieldBars: "Bars",
  fieldTempo: "Tempo (BPM)",
  fieldLoop: "Loop",
  fieldInstruments: "Instruments",
  fieldDescription: "Extra description",
  placeholderScene: "village / combat / menu",
  placeholderStyle: "jrpg / orchestral / 8-bit",
  placeholderMood: "gentle / tense",
  placeholderInstruments: "flute, strings, bass",
  placeholderDescription: "night market, soft intro, strong loop seam…",
  preferredSoundSources: "Preferred sound sources",
  preferredSoundSourcesNote:
    "Selected sources are considered first when they fit; the AI does not need to use all of them.",
  noOptionalSoundSources: "No imported sound sources found; only the built-in synth is available.",
  copyPrompt: "Copy prompt",
  generateWithProvider: "Generate with provider",
  openSettings: "Open Settings",
  configureProvider: "Configure the provider in Settings first.",
  promptFallbackLabel: "Prompt fallback",
  pasteAiJson: "Paste AI JSON",
  placeholderPaste: "Paste raw JSON, ```json fences, or text with explanation around it.",
  loadAiProject: "Load AI project",
  promptPreview: "Prompt preview",
  promptCopied: "Prompt copied to clipboard.",
  clipboardUnavailable: "Clipboard unavailable; select and copy the prompt below.",
  requestingProvider: "Requesting AI provider…",
  aiProjectLoadedWithWarnings: "AI project loaded with {warnings} warning(s).",
  validationFailed: "Validation failed: {error}",
  couldNotReadProject: "Could not read project: {error}",
  unsupportedProject: 'Unsupported project: schema_version must be "1.0" and ppq must be 480.',
  aiProjectLoadedBrowser: "AI project loaded (browser preview; not schema-validated).",

  aiModifyHeading: "AI Modify",
  aiModifyDesktopOnly: "AI modification runs in the desktop app.",
  modificationRequest: "Modification request",
  aiModifySelectionSummary:
    'Selected notes: {count} note(s) on track "{track}" ({trackId}) · bars {fromBar}–{toBar} (exclusive end).',
  placeholderModification: "e.g. make the melody in bar 2 more tense",
  modifyProject: "Modify project",
  modifying: "Modifying…",
  modifiedWithSummary: "Modified. {summary} · {warnings} warning(s).",
  retryingValidation: "Retrying with validation feedback…",
  modifiedAfterRetry: "Modified after retry. {summary} · {warnings} warning(s).",
  retriedNote: "(Retried once with validation feedback.)",

  soundSourcesHeading: "Sound sources",
  soundSourcesDesktopOnly: "Sound sources load in the desktop app.",
  refresh: "Refresh",
  refreshing: "Refreshing…",
  soundSourcesImportFile: "Import file",
  soundSourcesImportFolder: "Import folder",
  importing: "Importing…",
  deleting: "Deleting…",
  soundSourcesLoadFailed: "Could not load sound sources: {error}",
  soundSourcesImportSucceeded: "Sound source imported.",
  soundSourcesImportFailed: "Import failed.",
  soundSourcesImportError: "Import failed: {error}",
  soundSourcesDeleteSucceeded: "Sound source deleted.",
  soundSourcesDeleteFailed: "Delete failed.",
  soundSourcesDeleteError: "Delete failed: {error}",
  soundSourcesFilterName: "Sound sources",
  soundSourcesOverwriteTitle: "Overwrite existing sound source?",
  soundSourcesConflictPrompt: "Import conflicts with existing sound source(s):",
  soundSourcesConflictItem: "{name} → folder: {folder}",
  soundSourcesConflictExisting: "Existing: version {version}, {files} file(s), {bytes} byte(s)",
  soundSourcesConflictIncoming: "New import: version {version}, {files} file(s), {bytes} byte(s)",
  soundSourcesConflictComparison: "Comparison (new import vs existing): {comparison}",
  comparisonNewer: "newer than existing",
  comparisonOlder: "older than existing",
  comparisonSame: "same as existing",
  comparisonUnknown: "unknown (cannot compare)",
  soundSourcesOverwriteWarning:
    "Overwriting replaces the existing folder and manifest; file replacement cannot be undone.",
  soundSourcesDeleteTitle: "Delete sound source?",
  soundSourcesDeletePrompt:
    'Delete sound source "{name}" ({id})? This removes its folder and manifest from the sound-sources library.',
  soundSourcesDeleteAffected:
    "Tracks in the current project using this source ({count}): {tracks}",
  soundSourcesDeleteFallback:
    "These tracks will fall back to the built-in 8-bit synth (bass → triangle_bass, percussion → noise_perc, all others → square_lead).",
  soundSourcesDeleteUndo:
    "Undo only restores the project references; the sound source files remain deleted.",
  soundSourcesDeleteNoReferences: "No tracks in the current project use this source.",
  soundSourcesDeleteIrreversible: "Deleting sound source files cannot be undone.",
  directoryLabel: "Directory: ",
  unknownValue: "(unknown)",
  soundSourcesScanPrefix: "Sound sources live in ",
  soundSourcesScanSuffix:
    " next to the app executable (Windows/Linux), next to the .AppImage file (Linux AppImage), or in the app data directory (macOS). Each source is a <folder>/ folder in the library plus a root <folder>.source.json manifest; use Import file / Import folder to import, and Delete to remove a single source.",
  noSoundSources: "No sound sources installed.",
  commercialNotAllowed: "Commercial use not allowed; export will be blocked.",
  commercialUnknown:
    "Commercial use unknown; export will be blocked until the license is confirmed.",
  sourceMeta: "{type} · {version} · {license} · {count} preset(s)",
  sourceBuiltin: "built-in",

  versionsHeading: "Versions",
  saveVersion: "Save version",
  versionSaved: "Saved version.",
  noSavedVersions: "No saved versions.",
  restore: "Restore",
  delete: "Delete",

  playbackHeading: "Playback",
  play: "Play",
  stop: "Stop",
  audioUnavailable: "Audio unavailable",
  invalidNotes: "Project contains invalid notes; fix or validate before editing.",
  emptyTrackHint: "This track is empty. Alt+click the grid to add a note.",
  rollHelp:
    "Alt+click: add note · Drag: box select · Shift/Ctrl+click: toggle · Ctrl/Cmd+A: select all · Esc / right-click: clear",

  tracksHeading: "Tracks",
  addTrack: "Add track",
  addTrackFormHeading: "New track",
  addBar: "Add bar",
  addBarTitle:
    "Appends one bar. A Loop that ends at the project end is extended with it.",
  create: "Create",
  cancel: "Cancel",
  apply: "Apply",
  changeInstrument: "Change instrument",
  changeInstrumentShort: "Change",
  instrumentLabel: "Instrument",
  instrumentUnavailable: "(unavailable)",
  roleLabel: "Role",
  trackNameLabel: "Name",
  sourceIdLabel: "Source ID",
  presetLabel: "Preset",
  trackInstrumentLabel: "{name} instrument",
  trackMuteLabel: "{name} mute",
  trackSoloLabel: "{name} solo",
  trackVolumeLabel: "{name} volume",

  noteHeading: "Note",
  selectNotePrompt: "Select a note to edit it.",
  pitchField: "pitch",
  startField: "start",
  durationField: "duration",
  velocityField: "velocity",
  notePitchLabel: "Note pitch",
  noteStartLabel: "Note start",
  noteDurationLabel: "Note duration",
  noteVelocityLabel: "Note velocity",
  deleteNote: "Delete note",
  noteSelected: "1 note selected",
  notesSelected: "{count} notes selected",
  deleteNotes: "Delete notes",
  multiSelectHint:
    "Drag any selected note to move them together. Delete or Backspace removes them.",
  modifyWithAi: "Modify with AI…",

  noteAriaLabel: "{name} pitch {pitch} at tick {tick}",
  noteTitle: "{name} · pitch {pitch}",
};

export type TranslationKey = keyof typeof en;
export type TranslationParams = Record<string, string | number>;
export type Translate = (key: TranslationKey, params?: TranslationParams) => string;

type Dictionary = Record<TranslationKey, string>;

const zhHans: Dictionary = {
  language: "语言",
  subtitle: "AI 辅助 BGM 工作台",
  loadDemo: "加载示例",
  openJson: "打开 JSON",
  undo: "撤销",
  redo: "重做",
  validate: "校验",
  saveJson: "保存 JSON",
  exportWav: "导出 WAV",
  exportStems: "导出分轨",
  exportMidi: "导出 MIDI",
  exporting: "导出中…",
  exportWavTitle: "WAV 导出使用当前的 mute/solo/音量；v1 不应用声像。",
  exportStemsTitle:
    "未分组的分轨保留轨道单位增益，并将混音器增益写入清单的 default_volume（应用一次）。分组的分轨（track.stem_id）会将各轨道的增益烘焙进 WAV，并使用 default_volume = 1.0。分轨忽略 mute/solo 和当前会话混音。请在 Godot 中导入 adaptive 清单。",
  exportMidiTitle:
    "MIDI 只写入乐谱：所有轨道、通道 0、Loop 和段落标记。不应用 mute/solo/音量与声像。",
  unsavedChanges: "未保存的更改",
  manifestLabel: "清单：",
  stemsLabel: "分轨：",
  downloadFile: "下载 {name}",
  browserNotice: "浏览器预览：校验在桌面应用中运行。",
  pages: "页面",
  aiNotice: "AI 修改已应用：{summary} · {warnings} 条警告。",
  dismiss: "关闭",

  tabEdit: "编辑",
  tabAiCreate: "AI 创建",
  tabAiModify: "AI 修改",
  tabSounds: "音源",
  tabVersions: "版本",
  tabSettings: "设置",
  tabProject: "工程",

  statusDemoLoaded: "已加载示例工程。",
  statusLoaded: "已加载 {name}。",
  statusReadFailed: "无法读取文件：{error}",
  statusOpenCanceled: "已取消打开。",
  statusOpenFailed: "无法打开文件：{error}",
  statusAiProjectLoaded: "已加载 AI 工程。",
  statusAiModificationApplied: "AI 修改已应用。",
  statusVersionRestored: "已恢复版本。",
  statusEditRejected: "无法应用编辑：工程 JSON 必须是对象。",
  statusProjectEdited: "工程已编辑。",
  statusUndidEdit: "已撤销编辑。",
  statusRedidEdit: "已重做编辑。",
  statusValidateDesktopOnly: "校验在桌面应用中运行。",
  statusProjectValid: "工程有效。",
  statusProjectHasErrors: "工程存在错误；未保存任何内容。",
  statusValidationFailed: "校验失败：{error}",
  statusCannotSave: "无法保存：工程 JSON 必须是 JSON 对象。",
  statusDownloadStarted: "已开始下载。",
  statusSaveCanceled: "已取消保存。",
  statusSaved: "已保存到 {path}。",
  statusSaveFailed: "保存失败：{error}",
  statusChooseExportDir: "请选择导出文件夹…",
  statusExportCanceled: "已取消导出。",
  statusRendering: "渲染中…",
  statusExportedToDir: "已导出 {files} 至 {dir}。",
  statusExported: "已导出 {files}。",
  statusExportFailed: "导出失败：{error}",
  statusRenderingStems: "正在渲染分轨…",
  statusRenderingStemsProgress: "正在渲染分轨 {done}/{total}…",
  statusStemsExportedToDir: "已导出 {manifest} + {count} 个分轨至 {dir}。",
  statusStemsExported: "已导出 {manifest} + {count} 个分轨。",

  projectHeading: "工程",
  cannotReadProject: "无法读取工程：{error}",
  factsTempo: "速度",
  factsTimeSignature: "拍号",
  factsKey: "调性",
  factsLength: "长度",
  factsLoop: "Loop",
  factsTracks: "轨道",
  ticksCount: "{count} 个 tick",
  barsCount: "{count} 小节",
  notesCount: "{count} 个音符",
  factsLinear: "线性",
  colTrack: "轨道",
  colRole: "角色",
  colInstrument: "乐器",
  colNotes: "音符",
  colMixer: "混音器",
  mixerDefault: "默认",
  mixerPan: "声像 {value}",

  validationHeading: "校验",
  validationPrompt: "按“校验”检查当前 JSON。",
  validProject: "工程有效",
  errorCount: "{count} 个错误",
  warningCount: "{count} 条警告",
  errorsHeading: "错误",
  warningsHeading: "警告",
  rawJson: "原始 JSON",

  aiProviderHeading: "AI 提供商",
  baseUrl: "基础 URL",
  model: "模型",
  apiKey: "API 密钥",
  apiFormat: "API 格式",
  providerFormatOpenai: "OpenAI 兼容",
  providerFormatAnthropic: "Anthropic",
  providerFormatGemini: "Google Gemini",
  providerStoredNote:
    "适用于所有 AI 功能（AI 创建与 AI 修改）。仅保存在此设备本地。仅桌面端可用。",

  aiCreateHeading: "AI 创建",
  fieldScene: "场景 / 用途",
  fieldStyle: "风格",
  fieldMood: "情绪",
  fieldBars: "小节数",
  fieldTempo: "速度（BPM）",
  fieldLoop: "Loop",
  fieldInstruments: "乐器",
  fieldDescription: "补充描述",
  placeholderScene: "村庄 / 战斗 / 菜单",
  placeholderStyle: "日式 RPG / 管弦乐 / 8-bit",
  placeholderMood: "温柔 / 紧张",
  placeholderInstruments: "长笛、弦乐、贝斯",
  placeholderDescription: "夜市、柔和前奏、明显的 Loop 衔接…",
  preferredSoundSources: "优先音源",
  preferredSoundSourcesNote: "勾选的音源会被优先考虑，AI 不必全部使用。",
  noOptionalSoundSources: "未找到已导入的音源；仅提供内置音源。",
  copyPrompt: "复制提示词",
  generateWithProvider: "使用提供商生成",
  openSettings: "打开设置",
  configureProvider: "请先在设置中配置提供商。",
  promptFallbackLabel: "提示词备用文本",
  pasteAiJson: "粘贴 AI JSON",
  placeholderPaste: "粘贴原始 JSON、```json 代码块或带解释文字的文本。",
  loadAiProject: "加载 AI 工程",
  promptPreview: "提示词预览",
  promptCopied: "提示词已复制到剪贴板。",
  clipboardUnavailable: "剪贴板不可用；请选中并复制下方提示词。",
  requestingProvider: "正在请求 AI 提供商…",
  aiProjectLoadedWithWarnings: "已加载 AI 工程，共 {warnings} 条警告。",
  validationFailed: "校验失败：{error}",
  couldNotReadProject: "无法读取工程：{error}",
  unsupportedProject: '不支持的工程：schema_version 必须为 "1.0" 且 ppq 必须为 480。',
  aiProjectLoadedBrowser: "已加载 AI 工程（浏览器预览；未经过 schema 校验）。",

  aiModifyHeading: "AI 修改",
  aiModifyDesktopOnly: "AI 修改在桌面应用中运行。",
  modificationRequest: "修改请求",
  aiModifySelectionSummary:
    "选中音符：{count} 个 · 轨道“{track}”（{trackId}）· 小节 {fromBar}–{toBar}（终点不含）。",
  placeholderModification: "例如：让第 2 小节的主旋律更紧张",
  modifyProject: "修改工程",
  modifying: "修改中…",
  modifiedWithSummary: "已修改。{summary} · {warnings} 条警告。",
  retryingValidation: "正在根据校验反馈重试…",
  modifiedAfterRetry: "重试后已修改。{summary} · {warnings} 条警告。",
  retriedNote: "（已根据校验反馈重试一次。）",

  soundSourcesHeading: "音源",
  soundSourcesDesktopOnly: "音源在桌面应用中加载。",
  refresh: "刷新",
  refreshing: "刷新中…",
  soundSourcesImportFile: "导入文件",
  soundSourcesImportFolder: "导入文件夹",
  importing: "导入中…",
  deleting: "删除中…",
  soundSourcesLoadFailed: "无法加载音源：{error}",
  soundSourcesImportSucceeded: "音源已导入。",
  soundSourcesImportFailed: "导入失败。",
  soundSourcesImportError: "导入失败：{error}",
  soundSourcesDeleteSucceeded: "音源已删除。",
  soundSourcesDeleteFailed: "删除失败。",
  soundSourcesDeleteError: "删除失败：{error}",
  soundSourcesFilterName: "音源",
  soundSourcesOverwriteTitle: "覆盖已有音源？",
  soundSourcesConflictPrompt: "导入与已有音源冲突：",
  soundSourcesConflictItem: "{name} → 文件夹：{folder}",
  soundSourcesConflictExisting: "现有：版本 {version}，{files} 个文件，{bytes} 字节",
  soundSourcesConflictIncoming: "新导入：版本 {version}，{files} 个文件，{bytes} 字节",
  soundSourcesConflictComparison: "比较（新导入相对现有）：{comparison}",
  comparisonNewer: "比现有更新",
  comparisonOlder: "比现有更旧",
  comparisonSame: "与现有一致",
  comparisonUnknown: "未知（无法比较）",
  soundSourcesOverwriteWarning:
    "覆盖会替换已有文件夹与 manifest；文件替换不可撤销。",
  soundSourcesDeleteTitle: "删除音源？",
  soundSourcesDeletePrompt:
    "删除音源“{name}”（{id}）？这会从 sound-sources 音源库移除其文件夹与 manifest。",
  soundSourcesDeleteAffected: "当前工程使用该音源的轨道（{count}）：{tracks}",
  soundSourcesDeleteFallback:
    "这些轨道将回退到内置 8-bit 合成器（bass → triangle_bass，percussion → noise_perc，其余 → square_lead）。",
  soundSourcesDeleteUndo: "撤销只恢复工程引用；音源文件仍已删除。",
  soundSourcesDeleteNoReferences: "当前工程没有轨道使用该音源。",
  soundSourcesDeleteIrreversible: "删除音源文件不可撤销。",
  directoryLabel: "目录：",
  unknownValue: "（未知）",
  soundSourcesScanPrefix: "音源保存在 ",
  soundSourcesScanSuffix:
    "：Windows/Linux 在可执行文件旁，Linux AppImage 在 .AppImage 文件旁，macOS 在应用数据目录。每个音源是音源库内的 <folder>/ 文件夹 + 库根 <folder>.source.json manifest；使用“导入文件”/“导入文件夹”导入，使用“删除”删除单个音源。",
  noSoundSources: "未安装任何音源。",
  commercialNotAllowed: "不允许商业使用；导出将被阻止。",
  commercialUnknown: "商业使用许可未知；在确认许可证前导出将被阻止。",
  sourceMeta: "{type} · {version} · {license} · {count} 个预设",
  sourceBuiltin: "内置",

  versionsHeading: "版本",
  saveVersion: "保存版本",
  versionSaved: "已保存版本。",
  noSavedVersions: "没有已保存的版本。",
  restore: "恢复",
  delete: "删除",

  playbackHeading: "播放",
  play: "播放",
  stop: "停止",
  audioUnavailable: "音频不可用",
  invalidNotes: "工程包含无效音符；请先修复或校验后再编辑。",
  emptyTrackHint: "这条轨道还没有音符。按住 Alt 点击网格即可添加音符。",
  rollHelp: "按住 Alt 点击：添加音符 · 拖动：框选 · Shift/Ctrl 点击：增减选择 · Ctrl/Cmd+A：全选 · Esc / 右键：取消选择",

  tracksHeading: "轨道",
  addTrack: "添加轨道",
  addTrackFormHeading: "新建轨道",
  addBar: "添加小节",
  addBarTitle: "在末尾追加 1 小节。结束于工程末尾的 Loop 会同步延长。",
  create: "创建",
  cancel: "取消",
  apply: "应用",
  changeInstrument: "更改乐器",
  changeInstrumentShort: "更改",
  instrumentLabel: "乐器",
  instrumentUnavailable: "（不可用）",
  roleLabel: "角色",
  trackNameLabel: "名称",
  sourceIdLabel: "Source ID",
  presetLabel: "Preset",
  trackInstrumentLabel: "{name} 乐器",
  trackMuteLabel: "{name} 静音",
  trackSoloLabel: "{name} 独奏",
  trackVolumeLabel: "{name} 音量",

  noteHeading: "音符",
  selectNotePrompt: "选择一个音符进行编辑。",
  pitchField: "音高",
  startField: "起点",
  durationField: "时值",
  velocityField: "Velocity",
  notePitchLabel: "音符音高",
  noteStartLabel: "音符起点",
  noteDurationLabel: "音符时值",
  noteVelocityLabel: "音符 Velocity",
  deleteNote: "删除音符",
  noteSelected: "已选择 1 个音符",
  notesSelected: "已选择 {count} 个音符",
  deleteNotes: "删除音符",
  multiSelectHint: "拖动任一选中音符可整体移动；按 Delete 或 Backspace 删除。",
  modifyWithAi: "使用 AI 修改…",

  noteAriaLabel: "{name} 音高 {pitch}，tick {tick}",
  noteTitle: "{name} · 音高 {pitch}",
};

const zhHant: Dictionary = {
  language: "語言",
  subtitle: "AI 輔助 BGM 工作台",
  loadDemo: "載入範例",
  openJson: "開啟 JSON",
  undo: "復原",
  redo: "重做",
  validate: "驗證",
  saveJson: "儲存 JSON",
  exportWav: "匯出 WAV",
  exportStems: "匯出分軌",
  exportMidi: "匯出 MIDI",
  exporting: "匯出中…",
  exportWavTitle: "WAV 匯出使用目前的 mute/solo/音量；v1 不套用聲像。",
  exportStemsTitle:
    "未分組的分軌保留軌道單位增益，並將混音器增益寫入清單的 default_volume（套用一次）。分組的分軌（track.stem_id）會將各軌道的增益烘焙進 WAV，並使用 default_volume = 1.0。分軌忽略 mute/solo 和目前工作階段混音。請在 Godot 中匯入 adaptive 清單。",
  exportMidiTitle:
    "MIDI 只寫入樂譜：所有軌道、通道 0、Loop 和段落標記。不套用 mute/solo/音量與聲像。",
  unsavedChanges: "未儲存的變更",
  manifestLabel: "清單：",
  stemsLabel: "分軌：",
  downloadFile: "下載 {name}",
  browserNotice: "瀏覽器預覽：驗證在桌面應用程式中執行。",
  pages: "頁面",
  aiNotice: "AI 修改已套用：{summary} · {warnings} 則警告。",
  dismiss: "關閉",

  tabEdit: "編輯",
  tabAiCreate: "AI 創作",
  tabAiModify: "AI 修改",
  tabSounds: "音源",
  tabVersions: "版本",
  tabSettings: "設定",
  tabProject: "專案",

  statusDemoLoaded: "已載入範例專案。",
  statusLoaded: "已載入 {name}。",
  statusReadFailed: "無法讀取檔案：{error}",
  statusOpenCanceled: "已取消開啟。",
  statusOpenFailed: "無法開啟檔案：{error}",
  statusAiProjectLoaded: "已載入 AI 專案。",
  statusAiModificationApplied: "AI 修改已套用。",
  statusVersionRestored: "已還原版本。",
  statusEditRejected: "無法套用編輯：專案 JSON 必須是物件。",
  statusProjectEdited: "專案已編輯。",
  statusUndidEdit: "已復原編輯。",
  statusRedidEdit: "已重做編輯。",
  statusValidateDesktopOnly: "驗證在桌面應用程式中執行。",
  statusProjectValid: "專案有效。",
  statusProjectHasErrors: "專案有錯誤；未儲存任何內容。",
  statusValidationFailed: "驗證失敗：{error}",
  statusCannotSave: "無法儲存：專案 JSON 必須是 JSON 物件。",
  statusDownloadStarted: "已開始下載。",
  statusSaveCanceled: "已取消儲存。",
  statusSaved: "已儲存至 {path}。",
  statusSaveFailed: "儲存失敗：{error}",
  statusChooseExportDir: "請選擇匯出資料夾…",
  statusExportCanceled: "已取消匯出。",
  statusRendering: "渲染中…",
  statusExportedToDir: "已匯出 {files} 至 {dir}。",
  statusExported: "已匯出 {files}。",
  statusExportFailed: "匯出失敗：{error}",
  statusRenderingStems: "正在渲染分軌…",
  statusRenderingStemsProgress: "正在渲染分軌 {done}/{total}…",
  statusStemsExportedToDir: "已匯出 {manifest} + {count} 個分軌至 {dir}。",
  statusStemsExported: "已匯出 {manifest} + {count} 個分軌。",

  projectHeading: "專案",
  cannotReadProject: "無法讀取專案：{error}",
  factsTempo: "速度",
  factsTimeSignature: "拍號",
  factsKey: "調性",
  factsLength: "長度",
  factsLoop: "Loop",
  factsTracks: "軌道",
  ticksCount: "{count} 個 tick",
  barsCount: "{count} 小節",
  notesCount: "{count} 個音符",
  factsLinear: "線性",
  colTrack: "軌道",
  colRole: "角色",
  colInstrument: "樂器",
  colNotes: "音符",
  colMixer: "混音器",
  mixerDefault: "預設",
  mixerPan: "聲像 {value}",

  validationHeading: "驗證",
  validationPrompt: "按「驗證」檢查目前 JSON。",
  validProject: "專案有效",
  errorCount: "{count} 個錯誤",
  warningCount: "{count} 則警告",
  errorsHeading: "錯誤",
  warningsHeading: "警告",
  rawJson: "原始 JSON",

  aiProviderHeading: "AI 供應商",
  baseUrl: "基礎 URL",
  model: "模型",
  apiKey: "API 金鑰",
  apiFormat: "API 格式",
  providerFormatOpenai: "OpenAI 相容",
  providerFormatAnthropic: "Anthropic",
  providerFormatGemini: "Google Gemini",
  providerStoredNote:
    "適用於所有 AI 功能（AI 創作與 AI 修改）。僅儲存於此裝置本機。僅桌面端可用。",

  aiCreateHeading: "AI 創作",
  fieldScene: "場景 / 用途",
  fieldStyle: "風格",
  fieldMood: "情緒",
  fieldBars: "小節數",
  fieldTempo: "速度（BPM）",
  fieldLoop: "Loop",
  fieldInstruments: "樂器",
  fieldDescription: "補充描述",
  placeholderScene: "村莊 / 戰鬥 / 選單",
  placeholderStyle: "日式 RPG / 管弦樂 / 8-bit",
  placeholderMood: "溫柔 / 緊張",
  placeholderInstruments: "長笛、弦樂、貝斯",
  placeholderDescription: "夜市、柔和前奏、明顯的 Loop 銜接…",
  preferredSoundSources: "優先音源",
  preferredSoundSourcesNote: "勾選的音源會被優先考慮，AI 不必全部使用。",
  noOptionalSoundSources: "找不到已匯入的音源；僅提供內建音源。",
  copyPrompt: "複製提示詞",
  generateWithProvider: "使用供應商生成",
  openSettings: "開啟設定",
  configureProvider: "請先在設定中設定供應商。",
  promptFallbackLabel: "提示詞備用文字",
  pasteAiJson: "貼上 AI JSON",
  placeholderPaste: "貼上原始 JSON、```json 程式碼區塊或含說明文字的文本。",
  loadAiProject: "載入 AI 專案",
  promptPreview: "提示詞預覽",
  promptCopied: "提示詞已複製到剪貼簿。",
  clipboardUnavailable: "剪貼簿無法使用；請選取並複製下方提示詞。",
  requestingProvider: "正在請求 AI 供應商…",
  aiProjectLoadedWithWarnings: "已載入 AI 專案，共 {warnings} 則警告。",
  validationFailed: "驗證失敗：{error}",
  couldNotReadProject: "無法讀取專案：{error}",
  unsupportedProject: '不支援的專案：schema_version 必須為 "1.0" 且 ppq 必須為 480。',
  aiProjectLoadedBrowser: "已載入 AI 專案（瀏覽器預覽；未經過 schema 驗證）。",

  aiModifyHeading: "AI 修改",
  aiModifyDesktopOnly: "AI 修改在桌面應用程式中執行。",
  modificationRequest: "修改請求",
  aiModifySelectionSummary:
    "已選取音符：{count} 個 · 軌道「{track}」（{trackId}）· 小節 {fromBar}–{toBar}（終點不含）。",
  placeholderModification: "例如：讓第 2 小節的主旋律更緊張",
  modifyProject: "修改專案",
  modifying: "修改中…",
  modifiedWithSummary: "已修改。{summary} · {warnings} 則警告。",
  retryingValidation: "正在根據驗證回饋重試…",
  modifiedAfterRetry: "重試後已修改。{summary} · {warnings} 則警告。",
  retriedNote: "（已根據驗證回饋重試一次。）",

  soundSourcesHeading: "音源",
  soundSourcesDesktopOnly: "音源在桌面應用程式中載入。",
  refresh: "重新整理",
  refreshing: "重新整理中…",
  soundSourcesImportFile: "匯入檔案",
  soundSourcesImportFolder: "匯入資料夾",
  importing: "匯入中…",
  deleting: "刪除中…",
  soundSourcesLoadFailed: "無法載入音源：{error}",
  soundSourcesImportSucceeded: "音源已匯入。",
  soundSourcesImportFailed: "匯入失敗。",
  soundSourcesImportError: "匯入失敗：{error}",
  soundSourcesDeleteSucceeded: "音源已刪除。",
  soundSourcesDeleteFailed: "刪除失敗。",
  soundSourcesDeleteError: "刪除失敗：{error}",
  soundSourcesFilterName: "音源",
  soundSourcesOverwriteTitle: "覆蓋已有音源？",
  soundSourcesConflictPrompt: "匯入與已有音源衝突：",
  soundSourcesConflictItem: "{name} → 資料夾：{folder}",
  soundSourcesConflictExisting: "現有：版本 {version}，{files} 個檔案，{bytes} 位元組",
  soundSourcesConflictIncoming: "新匯入：版本 {version}，{files} 個檔案，{bytes} 位元組",
  soundSourcesConflictComparison: "比較（新匯入相對現有）：{comparison}",
  comparisonNewer: "比現有更新",
  comparisonOlder: "比現有更舊",
  comparisonSame: "與現有一致",
  comparisonUnknown: "未知（無法比較）",
  soundSourcesOverwriteWarning:
    "覆蓋會替換已有資料夾與 manifest；檔案替換不可復原。",
  soundSourcesDeleteTitle: "刪除音源？",
  soundSourcesDeletePrompt:
    "刪除音源「{name}」（{id}）？這會從 sound-sources 音源庫移除其資料夾與 manifest。",
  soundSourcesDeleteAffected: "目前專案使用該音源的軌道（{count}）：{tracks}",
  soundSourcesDeleteFallback:
    "這些軌道將回退到內建 8-bit 合成器（bass → triangle_bass，percussion → noise_perc，其餘 → square_lead）。",
  soundSourcesDeleteUndo: "復原只還原專案引用；音源檔案仍已刪除。",
  soundSourcesDeleteNoReferences: "目前專案沒有軌道使用該音源。",
  soundSourcesDeleteIrreversible: "刪除音源檔案不可復原。",
  directoryLabel: "目錄：",
  unknownValue: "（未知）",
  soundSourcesScanPrefix: "音源儲存在 ",
  soundSourcesScanSuffix:
    "：Windows/Linux 在可執行檔旁，Linux AppImage 在 .AppImage 檔案旁，macOS 在應用程式資料目錄。每個音源是音源庫內的 <folder>/ 資料夾 + 庫根 <folder>.source.json manifest；使用「匯入檔案」/「匯入資料夾」匯入，使用「刪除」刪除單一音源。",
  noSoundSources: "未安裝任何音源。",
  commercialNotAllowed: "不允許商業使用；匯出將被阻止。",
  commercialUnknown: "商業使用授權未知；在確認授權前匯出將被阻止。",
  sourceMeta: "{type} · {version} · {license} · {count} 個預設",
  sourceBuiltin: "內建",

  versionsHeading: "版本",
  saveVersion: "儲存版本",
  versionSaved: "已儲存版本。",
  noSavedVersions: "沒有已儲存的版本。",
  restore: "還原",
  delete: "刪除",

  playbackHeading: "播放",
  play: "播放",
  stop: "停止",
  audioUnavailable: "音訊無法使用",
  invalidNotes: "專案包含無效音符；請先修正或驗證後再編輯。",
  emptyTrackHint: "這條軌道還沒有音符。按住 Alt 點擊網格即可新增音符。",
  rollHelp: "按住 Alt 點擊：新增音符 · 拖曳：框選 · Shift/Ctrl 點擊：增減選取 · Ctrl/Cmd+A：全選 · Esc / 右鍵：取消選取",

  tracksHeading: "軌道",
  addTrack: "新增軌道",
  addTrackFormHeading: "新增軌道",
  addBar: "新增小節",
  addBarTitle: "在末尾追加 1 小節。結束於專案末尾的 Loop 會同步延長。",
  create: "建立",
  cancel: "取消",
  apply: "套用",
  changeInstrument: "變更樂器",
  changeInstrumentShort: "變更",
  instrumentLabel: "樂器",
  instrumentUnavailable: "（無法使用）",
  roleLabel: "角色",
  trackNameLabel: "名稱",
  sourceIdLabel: "Source ID",
  presetLabel: "Preset",
  trackInstrumentLabel: "{name} 樂器",
  trackMuteLabel: "{name} 靜音",
  trackSoloLabel: "{name} 獨奏",
  trackVolumeLabel: "{name} 音量",

  noteHeading: "音符",
  selectNotePrompt: "選取一個音符進行編輯。",
  pitchField: "音高",
  startField: "起點",
  durationField: "時值",
  velocityField: "Velocity",
  notePitchLabel: "音符音高",
  noteStartLabel: "音符起點",
  noteDurationLabel: "音符時值",
  noteVelocityLabel: "音符 Velocity",
  deleteNote: "刪除音符",
  noteSelected: "已選取 1 個音符",
  notesSelected: "已選取 {count} 個音符",
  deleteNotes: "刪除音符",
  multiSelectHint: "拖曳任一選取音符可整體移動；按 Delete 或 Backspace 刪除。",
  modifyWithAi: "使用 AI 修改…",

  noteAriaLabel: "{name} 音高 {pitch}，tick {tick}",
  noteTitle: "{name} · 音高 {pitch}",
};

const dictionaries: Record<Language, Dictionary> = {
  en,
  "zh-Hans": zhHans,
  "zh-Hant": zhHant,
};

export type LanguageStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
};

function defaultStorage(): LanguageStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function isLanguage(value: unknown): value is Language {
  return value === "en" || value === "zh-Hans" || value === "zh-Hant";
}

export function loadLanguage(storage: LanguageStorage | null = defaultStorage()): Language {
  try {
    const value = storage?.getItem(LANGUAGE_STORAGE_KEY) ?? null;
    return isLanguage(value) ? value : "en";
  } catch {
    return "en";
  }
}

export function saveLanguage(
  language: Language,
  storage: LanguageStorage | null = defaultStorage(),
): void {
  try {
    storage?.setItem(LANGUAGE_STORAGE_KEY, language);
  } catch {
    // Storage may be unavailable (private mode, quota); keep the in-memory choice.
  }
}

export function translate(
  language: Language,
  key: TranslationKey,
  params?: TranslationParams,
): string {
  const safeLanguage: Language = isLanguage(language) ? language : "en";
  const dictionary: Record<string, string | undefined> = dictionaries[safeLanguage] ?? en;
  const template = dictionary[key] ?? en[key] ?? key;
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match,
  );
}

/** A message stored in state as a descriptor so it re-renders when the language changes. */
export type UiMessage =
  | { key: TranslationKey; params?: TranslationParams }
  | { raw: string; suffixKey?: TranslationKey };

export function formatMessage(t: Translate, message: UiMessage): string {
  if ("key" in message) return t(message.key, message.params);
  return message.suffixKey ? `${message.raw}\n${t(message.suffixKey)}` : message.raw;
}

type I18nContextValue = {
  language: Language;
  setLanguage: (language: Language) => void;
  t: Translate;
};

const I18nContext = createContext<I18nContextValue | null>(null);

export function LanguageProvider({
  children,
  initialLanguage,
}: {
  children: ReactNode;
  initialLanguage?: Language;
}) {
  const [language, setLanguageState] = useState<Language>(
    () => initialLanguage ?? loadLanguage(),
  );

  useEffect(() => {
    if (typeof document !== "undefined") document.documentElement.lang = language;
  }, [language]);

  const value = useMemo<I18nContextValue>(
    () => ({
      language,
      setLanguage: (next: Language) => {
        if (!isLanguage(next)) return;
        setLanguageState(next);
        saveLanguage(next);
      },
      t: (key, params) => translate(language, key, params),
    }),
    [language],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const value = useContext(I18nContext);
  if (!value) throw new Error("useI18n must be used inside LanguageProvider");
  return value;
}
