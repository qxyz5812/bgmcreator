extends SceneTree

## Headless tests for the BGM Adaptive addon.
## Run: godot --headless --path godot --script res://tests/run_tests.gd
## Fixtures live in user://bgm_adaptive_test and are removed afterwards.

const BgmAdaptiveScript = preload("res://addons/bgm_adaptive/bgm_adaptive.gd")
const TEST_DIR := "user://bgm_adaptive_test"
const RATE := 44100
const FRAMES := 1000

var _passes := 0
var _failures := 0

func _init() -> void:
	_cleanup()
	DirAccess.make_dir_recursive_absolute(TEST_DIR)

	_test_valid_package()
	_test_missing_stem_becomes_silence()
	_test_bad_wav_becomes_silence()
	_test_loop_clamp_and_disabled()
	_test_mismatched_wav_warns_but_loads()
	_test_manifest_errors()
	_test_volume_zero_and_manifest_copy()
	_test_failed_reload_keeps_old_package()

	_cleanup()
	print("TESTS: %d passed, %d failed" % [_passes, _failures])
	quit(0 if _failures == 0 else 1)

func _test_valid_package() -> void:
	var prefix := "valid"
	_write_wav(_path(prefix + ".stem_a.wav"), FRAMES)
	_write_wav(_path(prefix + ".stem_b.wav"), FRAMES)
	var manifest := _manifest([
		_stem("a", prefix + ".stem_a.wav", 0.5),
		_stem("b", prefix + ".stem_b.wav", 0.25),
	], {"loop": {"start_seconds": 0.0, "end_seconds": 1.0, "start_sample": 0, "end_sample": FRAMES}})
	_write_manifest(_path(prefix + ".adaptive.json"), manifest)

	var node: Variant = _new_node()
	var loaded_count := [0]
	node.loaded.connect(func() -> void: loaded_count[0] += 1)
	var ok: bool = node.load_package(_path(prefix + ".adaptive.json"))
	_check(ok, "valid: load_package returns true")
	_check(loaded_count[0] == 1, "valid: loaded emitted once")
	_check(node.get_stem_ids() == PackedStringArray(["a", "b"]), "valid: ids in stems order")
	var stream: AudioStreamSynchronized = node.get("_stream")
	_check(stream != null and stream.stream_count == 2, "valid: stream_count == 2")
	var wav: AudioStreamWAV = stream.get_sync_stream(0)
	_check(wav.loop_mode == AudioStreamWAV.LOOP_FORWARD, "valid: loop_mode LOOP_FORWARD")
	_check(wav.loop_begin == 0 and wav.loop_end == FRAMES - 1,
		"valid: loop_begin/end == 0/%d" % (FRAMES - 1))
	_check(is_equal_approx(stream.get_sync_stream_volume(0), linear_to_db(0.5)),
		"valid: default_volume 0.5 -> dB")
	_check(is_equal_approx(stream.get_sync_stream_volume(1), linear_to_db(0.25)),
		"valid: default_volume 0.25 -> dB")
	node.free()

func _test_missing_stem_becomes_silence() -> void:
	var prefix := "missing"
	_write_wav(_path(prefix + ".stem_a.wav"), FRAMES)
	var manifest := _manifest([
		_stem("a", prefix + ".stem_a.wav", 1.0),
		_stem("b", prefix + ".stem_b.wav", 1.0),
	])
	_write_manifest(_path(prefix + ".adaptive.json"), manifest)

	var node: Variant = _new_node()
	var ok: bool = node.load_package(_path(prefix + ".adaptive.json"))
	_check(ok, "missing stem: package still loads")
	_check(node.get_stem_ids() == PackedStringArray(["a", "b"]), "missing stem: ids kept")
	var stream: AudioStreamSynchronized = node.get("_stream")
	var silent: AudioStreamWAV = stream.get_sync_stream(1)
	_check(silent != null and silent.data.size() == FRAMES * 4,
		"missing stem: same-length silent placeholder")
	_check(silent.stereo and silent.mix_rate == RATE,
		"missing stem: placeholder uses manifest format")
	node.free()

func _test_bad_wav_becomes_silence() -> void:
	var cases := {
		"8bit": func(path: String) -> void: _write_wav(path, FRAMES, 8, 1, true),
		"float": func(path: String) -> void: _write_wav(path, FRAMES, 32, 3, true),
		"truncated": func(path: String) -> void: _write_bytes(path, PackedByteArray([82, 73, 70, 70])),
		"nodata": func(path: String) -> void: _write_wav(path, FRAMES, 16, 1, false),
	}
	for case_name: String in cases.keys():
		var prefix := "bad_" + case_name
		var wav_name := prefix + ".stem.wav"
		cases[case_name].call(_path(wav_name))
		_write_manifest(_path(prefix + ".adaptive.json"), _manifest([
			_stem("s", wav_name, 1.0),
		]))
		var node: Variant = _new_node()
		var ok: bool = node.load_package(_path(prefix + ".adaptive.json"))
		_check(ok, "bad wav (%s): load still succeeds" % case_name)
		var stream: AudioStreamSynchronized = node.get("_stream")
		var wav: AudioStreamWAV = stream.get_sync_stream(0) if stream != null else null
		_check(wav != null and wav.data.size() == FRAMES * 4,
			"bad wav (%s): silent placeholder used" % case_name)
		node.free()

func _test_loop_clamp_and_disabled() -> void:
	var prefix := "loop"
	_write_wav(_path(prefix + ".stem.wav"), FRAMES)

	_write_manifest(_path(prefix + "_clamp.adaptive.json"), _manifest([
		_stem("s", prefix + ".stem.wav", 1.0),
	], {"loop": {"start_seconds": 0.0, "end_seconds": 1.0,
		"start_sample": -100, "end_sample": FRAMES + 500}}))
	var node: Variant = _new_node()
	_check(node.load_package(_path(prefix + "_clamp.adaptive.json")), "loop clamp: loads")
	var wav: AudioStreamWAV = node.get("_stream").get_sync_stream(0)
	_check(wav.loop_mode == AudioStreamWAV.LOOP_FORWARD and wav.loop_begin == 0 \
		and wav.loop_end == FRAMES - 1, "loop clamp: begin/end clamped to wav frames")
	node.free()

	_write_manifest(_path(prefix + "_none.adaptive.json"), _manifest([
		_stem("s", prefix + ".stem.wav", 1.0),
	]))
	node = _new_node()
	_check(node.load_package(_path(prefix + "_none.adaptive.json")), "no loop: loads")
	wav = node.get("_stream").get_sync_stream(0)
	_check(wav.loop_mode == AudioStreamWAV.LOOP_DISABLED, "no loop: LOOP_DISABLED")
	node.free()

func _test_mismatched_wav_warns_but_loads() -> void:
	var prefix := "mismatch"
	_write_wav(_path(prefix + ".stem.wav"), 500)
	_write_manifest(_path(prefix + ".adaptive.json"), _manifest([
		_stem("s", prefix + ".stem.wav", 1.0),
	]))
	var node: Variant = _new_node()
	_check(node.load_package(_path(prefix + ".adaptive.json")),
		"mismatched wav: load succeeds")
	var stream: AudioStreamSynchronized = node.get("_stream")
	var wav: AudioStreamWAV = stream.get_sync_stream(0)
	_check(wav.data.size() == 500 * 4,
		"mismatched wav: real stem kept, not replaced by placeholder")
	_check(node.get_stem_ids() == PackedStringArray(["s"]), "mismatched wav: ids kept")
	node.free()

func _test_manifest_errors() -> void:
	var stem := _stem("s", "nope.wav", 1.0)

	var bad_format := _manifest([stem])
	bad_format["format"] = "bgm-tools-wav"
	_expect_failure("manifest: unknown format", bad_format)

	var bad_major := _manifest([stem])
	bad_major["format_version"] = "2.0"
	_expect_failure("manifest: major 2", bad_major)

	_expect_failure("manifest: empty stems", _manifest([]))

	var many := []
	for i in 33:
		many.append(_stem("s%d" % i, "nope%d.wav" % i, 1.0))
	_expect_failure("manifest: 33 stems", _manifest(many))

	_expect_failure("manifest: duplicate ids",
		_manifest([_stem("dup", "a.wav", 1.0), _stem("dup", "b.wav", 1.0)]))

	var no_frames := _manifest([stem])
	no_frames.erase("frames")
	_expect_failure("manifest: missing frames", no_frames)

	var zero_frames := _manifest([stem])
	zero_frames["frames"] = 0
	_expect_failure("manifest: frames 0", zero_frames)

	var zero_rate := _manifest([stem])
	zero_rate["sample_rate"] = 0
	_expect_failure("manifest: sample_rate 0", zero_rate)

	var bad_channels := _manifest([stem])
	bad_channels["channels"] = 3
	_expect_failure("manifest: channels 3", bad_channels)

	var bad_bits := _manifest([stem])
	bad_bits["bit_depth"] = 8
	_expect_failure("manifest: bit_depth 8", bad_bits)

func _test_volume_zero_and_manifest_copy() -> void:
	var prefix := "copy"
	_write_wav(_path(prefix + ".stem.wav"), FRAMES)
	_write_manifest(_path(prefix + ".adaptive.json"), _manifest([
		_stem("s", prefix + ".stem.wav", 1.0),
	]))
	var node: Variant = _new_node()
	_check(node.load_package(_path(prefix + ".adaptive.json")), "copy/volume: loads")
	node.set_stem_volume("s", 0.0)
	var stream: AudioStreamSynchronized = node.get("_stream")
	_check(is_equal_approx(stream.get_sync_stream_volume(0), -80.0),
		"set_stem_volume(0) is -80 dB")

	var manifest: Dictionary = node.get_manifest()
	manifest["title"] = "hacked"
	manifest["stems"][0]["id"] = "hacked"
	_check(node.get_manifest()["title"] != "hacked", "get_manifest: top-level copy")
	_check(node.get_manifest()["stems"][0]["id"] == "s", "get_manifest: nested copy")
	node.free()

func _test_failed_reload_keeps_old_package() -> void:
	var prefix := "keep"
	_write_wav(_path(prefix + ".stem.wav"), FRAMES)
	_write_manifest(_path(prefix + ".adaptive.json"), _manifest([
		_stem("s", prefix + ".stem.wav", 1.0),
	]))
	var node: Variant = _new_node()
	_check(node.load_package(_path(prefix + ".adaptive.json")), "reload: first load succeeds")
	var failed := [""]
	node.load_failed.connect(func(reason: String) -> void: failed[0] = reason)
	var ok: bool = node.load_package(_path("does_not_exist.adaptive.json"))
	_check(not ok, "reload: missing manifest returns false")
	_check(not failed[0].is_empty(), "reload: load_failed emitted")
	_check(node.get_stem_ids() == PackedStringArray(["s"]), "reload: old package kept")
	_check(node.get_manifest()["title"] == "Test", "reload: old manifest kept")
	node.free()

func _expect_failure(label: String, manifest: Dictionary) -> void:
	var prefix := label.replace(" ", "_").replace(":", "").replace("/", "_")
	var path := _path(prefix + ".adaptive.json")
	_write_manifest(path, manifest)
	var node: Variant = _new_node()
	var reasons := [""]
	node.load_failed.connect(func(reason: String) -> void: reasons[0] = reason)
	var ok: bool = node.load_package(path)
	_check(not ok, label + ": load_package false")
	_check(not reasons[0].is_empty(), label + ": load_failed reason set")
	_check(node.get("_stream") == null, label + ": no stream installed")
	node.free()

func _new_node() -> Variant:
	var node: Variant = BgmAdaptiveScript.new()
	node.autoplay = false
	return node

func _stem(id: String, file: String, volume: float) -> Dictionary:
	return {
		"id": id,
		"name": id,
		"role": "other",
		"file": file,
		"track_ids": [id],
		"default_volume": volume,
	}

func _manifest(stems: Array, extra: Dictionary = {}) -> Dictionary:
	var manifest := {
		"format": "bgm-tools-adaptive",
		"format_version": "1.0",
		"project_id": "test",
		"project_schema_version": "1.0",
		"title": "Test",
		"tempo": 120,
		"ppq": 480,
		"time_signature": {"numerator": 4, "denominator": 4},
		"key": {"tonic": "C", "mode": "major"},
		"length_seconds": float(FRAMES) / RATE,
		"frames": FRAMES,
		"sample_rate": RATE,
		"channels": 2,
		"bit_depth": 16,
		"stems": stems,
		"created_at": "2026-12-08T12:00:00.000Z",
	}
	manifest.merge(extra, true)
	return manifest

func _write_manifest(path: String, manifest: Dictionary) -> void:
	var file := FileAccess.open(path, FileAccess.WRITE)
	if file == null:
		_fail("could not write " + path)
		return
	file.store_string(JSON.stringify(manifest))
	file.close()

func _write_bytes(path: String, bytes: PackedByteArray) -> void:
	var file := FileAccess.open(path, FileAccess.WRITE)
	if file == null:
		_fail("could not write " + path)
		return
	file.store_buffer(bytes)
	file.close()

## Minimal WAV writer; `audio_format` 1 = PCM, 3 = IEEE float.
func _write_wav(path: String, frames: int, bits := 16, audio_format := 1,
		with_data := true) -> void:
	var channels := 2
	var block_align := channels * bits / 8
	var data_size := frames * block_align if with_data else 0
	var bytes := PackedByteArray()
	bytes.append_array("RIFF".to_ascii_buffer())
	bytes.append_array(_u32_bytes(36 + data_size))
	bytes.append_array("WAVE".to_ascii_buffer())
	bytes.append_array("fmt ".to_ascii_buffer())
	bytes.append_array(_u32_bytes(16))
	bytes.append_array(_u16_bytes(audio_format))
	bytes.append_array(_u16_bytes(channels))
	bytes.append_array(_u32_bytes(RATE))
	bytes.append_array(_u32_bytes(RATE * block_align))
	bytes.append_array(_u16_bytes(block_align))
	bytes.append_array(_u16_bytes(bits))
	if with_data:
		bytes.append_array("data".to_ascii_buffer())
		bytes.append_array(_u32_bytes(data_size))
		var offset := bytes.size()
		bytes.resize(offset + data_size)
	_write_bytes(path, bytes)

func _u16_bytes(value: int) -> PackedByteArray:
	var bytes := PackedByteArray()
	bytes.resize(2)
	bytes.encode_u16(0, value)
	return bytes

func _u32_bytes(value: int) -> PackedByteArray:
	var bytes := PackedByteArray()
	bytes.resize(4)
	bytes.encode_u32(0, value)
	return bytes

func _path(name: String) -> String:
	return TEST_DIR.path_join(name)

func _check(condition: bool, label: String) -> void:
	if condition:
		_passes += 1
		print("PASS ", label)
	else:
		_fail(label)

func _fail(label: String) -> void:
	_failures += 1
	printerr("FAIL ", label)

func _cleanup() -> void:
	var dir := DirAccess.open(TEST_DIR)
	if dir == null:
		return
	for file in dir.get_files():
		dir.remove(file)
	DirAccess.remove_absolute(TEST_DIR)
