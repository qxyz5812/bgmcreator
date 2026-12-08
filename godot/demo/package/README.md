# demo/package

把 BGM Tools 的 **Export Stems** 产物放到这里：

```text
prj_demo_001.adaptive.json
prj_demo_001.stem.<track_id>.wav
```

`main.tscn` 默认读取 `res://demo/package/prj_demo_001.adaptive.json`。
换成别的工程时，改 `demo/main.gd` 里的 `DEFAULT_MANIFEST`，或在编辑器里设置
`BgmAdaptive` 节点的 `manifest_path`。

没有这些文件时 demo 仍能启动，界面会提示去导出。
