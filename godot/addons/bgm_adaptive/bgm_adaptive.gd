class_name BgmAdaptive
extends Node

## Loads an Okameinko adaptive package (one manifest + one WAV per stem) and
## plays every stem in lockstep through a single AudioStreamSynchronized.
## Manifest format: docs/contracts/adaptive-package.md (v1).
##
## A broken/missing stem is replaced by silence so the other layers keep
## playing; only manifest-level errors make `load_package` fail.

signal loaded
signal load_failed(reason: String)

const FORMAT_ID := "okameinko-adaptive"
const SUPPORTED_MAJOR := 1
const MAX_STREAMS := 32
## linear_to_db(0.0001) == -80 dB, i.e. `set_stem_volume(id, 0)` is near-silent.
const MIN_LINEAR_VOLUME := 0.0001

@export_file("*.json") var manifest_path := ""
@export var autoplay := true

var _manifest: Dictionary = {}
var _stem_ids := PackedStringArray()
var _stream: AudioStreamSynchronized
var _player: AudioStreamPlayer

func _ready() -> void:
	if not manifest_path.is_empty():
		load_package(manifest_path)

## Loads (or reloads) a package. Emits `loaded` or `load_failed(reason)`.
## The current package keeps playing if the new one fails to load.
func load_package(path: String) -> bool:
	var result := _read_package(path)
	if result.has("reason"):
		var reason: String = result["reason"]
		push_error("BgmAdaptive: " + reason)
		load_failed.emit(reason)
		return false
	_swap_package(result["stream"], result["manifest"], result["ids"], path)
	loaded.emit()
	return true

func play() -> void:
	if _player != null and _player.stream != null:
		_player.play()

func stop() -> void:
	if _player != null:
		_player.stop()

## Linear 0–1. 0 is defined as -80 dB (near-silent), not a hard mute.
## Stem WAVs are unit gain, so this is the only place the gain is applied.
func set_stem_volume(stem_id: String, linear: float) -> void:
	_set_stem_volume_db(stem_id, linear_to_db(clampf(linear, MIN_LINEAR_VOLUME, 1.0)))

func set_stem_volume_db(stem_id: String, db: float) -> void:
	_set_stem_volume_db(stem_id, db)

func get_stem_ids() -> PackedStringArray:
	return _stem_ids.duplicate()

## Deep copy so callers cannot mutate the loaded package by accident.
func get_manifest() -> Dictionary:
	return _manifest.duplicate(true)

func _read_package(path: String) -> Dictionary:
	if not FileAccess.file_exists(path):
		return _failure("Manifest not found: %s" % path)
	var text := FileAccess.get_file_as_string(path)
	if text.is_empty():
		return _failure("Manifest is empty or unreadable: %s" % path)
	var parsed: Variant = JSON.parse_string(text)
	if typeof(parsed) != TYPE_DICTIONARY:
		return _failure("Manifest is not a JSON object: %s" % path)
	var data: Dictionary = parsed

	if str(data.get("format", "")) != FORMAT_ID:
		return _failure("Not an Okameinko adaptive manifest (format != \"%s\")" % FORMAT_ID)
	var version := str(data.get("format_version", ""))
	var major := version.get_slice(".", 0).to_int()
	if major != SUPPORTED_MAJOR:
		return _failure("Unsupported format_version \"%s\" (this addon reads major %d)" % [version, SUPPORTED_MAJOR])

	var frames := _as_int(data.get("frames"), -1)
	var sample_rate := _as_int(data.get("sample_rate"), -1)
	var channels := _as_int(data.get("channels"), -1)
	var bit_depth := _as_int(data.get("bit_depth"), -1)
	if frames < 1:
		return _failure("Manifest frames must be >= 1")
	if sample_rate < 1:
		return _failure("Manifest sample_rate must be >= 1")
	if channels < 1 or channels > 2:
		return _failure("Manifest channels must be 1 or 2")
	if bit_depth != 16:
		return _failure("Unsupported bit_depth %d (expected 16)" % bit_depth)

	var stems: Variant = data.get("stems")
	if typeof(stems) != TYPE_ARRAY or (stems as Array).is_empty():
		return _failure("Manifest has no stems")
	var stem_list: Array = stems
	if stem_list.size() > MAX_STREAMS:
		return _failure("Too many stems: %d (AudioStreamSynchronized supports at most %d)" %
			[stem_list.size(), MAX_STREAMS])

	var ids := PackedStringArray()
	var seen := {}
	for i in stem_list.size():
		var entry: Variant = stem_list[i]
		if typeof(entry) != TYPE_DICTIONARY:
			return _failure("stems[%d] is not an object" % i)
		var stem: Dictionary = entry
		var id := str(stem.get("id", ""))
		if id.is_empty():
			return _failure("stems[%d] has no id" % i)
		if seen.has(id):
			return _failure("Duplicate stem id \"%s\"" % id)
		seen[id] = true
		if str(stem.get("file", "")).is_empty():
			return _failure("Stem \"%s\" has no file" % id)
		ids.append(id)

	var loop: Variant = data.get("loop")
	var base_dir := path.get_base_dir()
	var stream := AudioStreamSynchronized.new()
	stream.stream_count = stem_list.size()
	for i in stem_list.size():
		var stem: Dictionary = stem_list[i]
		var id := str(stem["id"])
		var wav_path := base_dir.path_join(str(stem["file"]))
		var wav := _load_wav(wav_path)
		if wav == null:
			push_warning("BgmAdaptive: stem \"%s\" failed to load, playing silence: %s" %
				[id, wav_path])
			wav = _silent_wav(frames, sample_rate, channels)
		else:
			_warn_mismatch(id, wav, frames, sample_rate, channels, bit_depth)
		_apply_loop(wav, loop)

		var volume := clampf(_as_float(stem.get("default_volume"), 1.0), MIN_LINEAR_VOLUME, 1.0)
		stream.set_sync_stream(i, wav)
		stream.set_sync_stream_volume(i, linear_to_db(volume))
	return {"stream": stream, "manifest": data, "ids": ids}

## Imported WAVs (editor / PCK) go through ResourceLoader, loose files fall
## back to the RIFF parser. Godot 4.3 has no AudioStreamWAV.load_from_file.
func _load_wav(path: String) -> AudioStreamWAV:
	if ResourceLoader.exists(path):
		var resource: Resource = load(path)
		if resource is AudioStreamWAV:
			return (resource as AudioStreamWAV).duplicate()
	if not FileAccess.file_exists(path):
		return null
	return _parse_wav(path)

func _parse_wav(path: String) -> AudioStreamWAV:
	var bytes := FileAccess.get_file_as_bytes(path)
	if bytes.size() < 12 or bytes.slice(0, 4).get_string_from_ascii() != "RIFF" \
			or bytes.slice(8, 12).get_string_from_ascii() != "WAVE":
		return null
	var audio_format := 0
	var channels := 0
	var mix_rate := 0
	var bits := 0
	var pcm := PackedByteArray()
	var pos := 12
	while pos + 8 <= bytes.size():
		var chunk_id := bytes.slice(pos, pos + 4).get_string_from_ascii()
		var chunk_size := bytes.decode_u32(pos + 4)
		var body := pos + 8
		if body + chunk_size > bytes.size():
			break
		if chunk_id == "fmt " and chunk_size >= 16:
			audio_format = bytes.decode_u16(body)
			channels = bytes.decode_u16(body + 2)
			mix_rate = bytes.decode_u32(body + 4)
			bits = bytes.decode_u16(body + 14)
		elif chunk_id == "data":
			pcm = bytes.slice(body, body + chunk_size)
		pos = body + chunk_size + (chunk_size & 1)
	if audio_format != 1 or bits != 16 or channels < 1 or channels > 2 or mix_rate <= 0 or pcm.is_empty():
		return null
	var wav := AudioStreamWAV.new()
	wav.format = AudioStreamWAV.FORMAT_16_BITS
	wav.stereo = channels == 2
	wav.mix_rate = mix_rate
	wav.data = pcm
	return wav

## Same length/format as a failing stem so synchronization is unaffected.
func _silent_wav(frames: int, sample_rate: int, channels: int) -> AudioStreamWAV:
	var wav := AudioStreamWAV.new()
	wav.format = AudioStreamWAV.FORMAT_16_BITS
	wav.stereo = channels == 2
	wav.mix_rate = sample_rate
	var data := PackedByteArray()
	data.resize(frames * channels * 2)
	wav.data = data
	return wav

func _warn_mismatch(stem_id: String, wav: AudioStreamWAV, frames: int,
		sample_rate: int, channels: int, bit_depth: int) -> void:
	var wav_channels := 2 if wav.stereo else 1
	var wav_bits := 16 if wav.format == AudioStreamWAV.FORMAT_16_BITS else 0
	if wav.mix_rate == sample_rate and wav_channels == channels and wav_bits == bit_depth \
			and _frame_count(wav) == frames:
		return
	push_warning("BgmAdaptive: stem \"%s\" WAV does not match manifest (wav: %d Hz, %d ch, %d-bit, %d frames; manifest: %d Hz, %d ch, %d-bit, %d frames)" %
		[stem_id, wav.mix_rate, wav_channels, wav_bits, _frame_count(wav),
		sample_rate, channels, bit_depth, frames])

## The manifest loop is half-open. Godot's `loop_end` has the same value as
## `smpl.end`, so it is `end_sample - 1`.
func _apply_loop(wav: AudioStreamWAV, loop: Variant) -> void:
	if typeof(loop) != TYPE_DICTIONARY:
		wav.loop_mode = AudioStreamWAV.LOOP_DISABLED
		return
	var start := _as_int((loop as Dictionary).get("start_sample"), 0)
	var end := _as_int((loop as Dictionary).get("end_sample"), 0)
	var last_frame := _frame_count(wav) - 1
	if end <= start or last_frame <= 0:
		push_warning("BgmAdaptive: ignoring unusable loop %s" % str(loop))
		wav.loop_mode = AudioStreamWAV.LOOP_DISABLED
		return
	wav.loop_mode = AudioStreamWAV.LOOP_FORWARD
	wav.loop_begin = clampi(start, 0, last_frame)
	wav.loop_end = clampi(end - 1, wav.loop_begin, last_frame)

func _frame_count(wav: AudioStreamWAV) -> int:
	return int(round(wav.get_length() * wav.mix_rate))

func _swap_package(stream: AudioStreamSynchronized, manifest: Dictionary,
		ids: PackedStringArray, path: String) -> void:
	_clear()
	_manifest = manifest
	_stem_ids = ids
	_stream = stream
	manifest_path = path
	_player = AudioStreamPlayer.new()
	_player.name = "StemPlayer"
	_player.stream = stream
	add_child(_player)
	if autoplay:
		_player.play()

func _set_stem_volume_db(stem_id: String, db: float) -> void:
	var index := _stem_ids.find(stem_id)
	if index < 0 or _stream == null:
		push_warning("BgmAdaptive: unknown stem \"%s\"" % stem_id)
		return
	_stream.set_sync_stream_volume(index, db)

func _clear() -> void:
	if _player != null:
		_player.stop()
		_player.free()
		_player = null
	_stream = null
	_manifest = {}
	_stem_ids = PackedStringArray()

func _failure(reason: String) -> Dictionary:
	return {"reason": reason}

func _as_float(value: Variant, fallback: float) -> float:
	if typeof(value) == TYPE_INT or typeof(value) == TYPE_FLOAT:
		return float(value)
	return fallback

func _as_int(value: Variant, fallback: int) -> int:
	if typeof(value) == TYPE_INT or typeof(value) == TYPE_FLOAT:
		return int(value)
	return fallback

func _exit_tree() -> void:
	stop()
	if _player != null:
		_player.stream = null
	_stream = null
