# demo/package

Put **Export Stems** output from Okameinko here:

```text
prj_demo_001.adaptive.json
prj_demo_001.stem.<track_id>.wav
```

`main.tscn` reads `res://demo/package/prj_demo_001.adaptive.json` by default.
To use a different project, change `DEFAULT_MANIFEST` in `demo/main.gd`, or set the `BgmAdaptive` node's `manifest_path` in the editor.

Without these files the demo still starts and the UI prompts you to export.
