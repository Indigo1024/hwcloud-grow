# portal（静态介绍页）

可选的静态介绍页源码，用来构建展示页和同步 `manifest.json`。日常跑自动化任务和本地 Web 面板（`panel/` + `panel-server.py`）不需要构建这个目录。

## 本地构建与预览

```bash
cd portal
npm install
npm run build
npm run preview
```

## 任务元数据

介绍页使用的任务数据在 `src/data/tasks.json`。修改后运行 `npm run build` 重新生成静态页，按需同步根目录的 `manifest.json`。

仓库地址：https://github.com/Indigo1024/hwcloud-grow
