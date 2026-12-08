extends Control

## Demo for the BGM Adaptive addon. Builds its UI in code so the whole demo is
## two files. Drop an exported package into `demo/package/` to hear it.

const DEFAULT_MANIFEST := "res://demo/package/prj_demo_001.adaptive.json"
const PACKAGE_HINT := "Export Stems from BGM Tools and copy the files into godot/demo/package/."

var _status: Label
var _stems_box: VBoxContainer
var _adaptive: BgmAdaptive

func _ready() -> void:
	_build_ui()
	_adaptive = BgmAdaptive.new()
	_adaptive.name = "BgmAdaptive"
	_adaptive.manifest_path = DEFAULT_MANIFEST
	_adaptive.autoplay = true
	_adaptive.loaded.connect(_on_loaded)
	_adaptive.load_failed.connect(_on_load_failed)
	add_child(_adaptive)

func _build_ui() -> void:
	var margin := MarginContainer.new()
	margin.set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
	for side in ["left", "top", "right", "bottom"]:
		margin.add_theme_constant_override("margin_" + side, 24)
	add_child(margin)

	var box := VBoxContainer.new()
	box.add_theme_constant_override("separation", 12)
	margin.add_child(box)

	var title := Label.new()
	title.text = "BGM Adaptive Demo"
	title.add_theme_font_size_override("font_size", 24)
	box.add_child(title)

	_status = Label.new()
	_status.text = "Loading package..."
	_status.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	box.add_child(_status)

	var buttons := HBoxContainer.new()
	box.add_child(buttons)
	var play_button := Button.new()
	play_button.text = "Play"
	play_button.pressed.connect(_on_play)
	buttons.add_child(play_button)
	var stop_button := Button.new()
	stop_button.text = "Stop"
	stop_button.pressed.connect(_on_stop)
	buttons.add_child(stop_button)

	_stems_box = VBoxContainer.new()
	_stems_box.add_theme_constant_override("separation", 8)
	box.add_child(_stems_box)

func _on_loaded() -> void:
	_status.text = "Loaded %d stems from %s" % [_adaptive.get_stem_ids().size(), _adaptive.manifest_path]
	for child in _stems_box.get_children():
		child.queue_free()
	var stems: Array = _adaptive.get_manifest().get("stems", [])
	for stem in stems:
		if typeof(stem) == TYPE_DICTIONARY:
			_add_stem_row(stem)

func _add_stem_row(stem: Dictionary) -> void:
	var row := HBoxContainer.new()
	_stems_box.add_child(row)

	var name_label := Label.new()
	name_label.text = str(stem.get("name", stem.get("id", "?")))
	name_label.custom_minimum_size = Vector2(160, 0)
	row.add_child(name_label)

	var slider := HSlider.new()
	slider.min_value = 0.0
	slider.max_value = 1.0
	slider.step = 0.001
	slider.value = clampf(float(stem.get("default_volume", 1.0)), 0.0, 1.0)
	slider.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	slider.value_changed.connect(_on_slider_changed.bind(str(stem.get("id", ""))))
	row.add_child(slider)

	var value_label := Label.new()
	value_label.text = "%.2f" % slider.value
	value_label.custom_minimum_size = Vector2(48, 0)
	slider.value_changed.connect(func(value: float) -> void: value_label.text = "%.2f" % value)
	row.add_child(value_label)

func _on_slider_changed(value: float, stem_id: String) -> void:
	_adaptive.set_stem_volume(stem_id, value)

func _on_play() -> void:
	_adaptive.play()

func _on_stop() -> void:
	_adaptive.stop()

func _on_load_failed(reason: String) -> void:
	_status.text = "Package not loaded: %s\n%s" % [reason, PACKAGE_HINT]
