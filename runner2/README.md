# runner2（第二账号执行器）

第二账号（`HWCLOUD_ACCOUNT=acct2`）的独立执行器目录，和 `runner/` 隔离登录态、日志、锁文件与 GitCode 令牌（`~/.gitcode-acct2/auth.toml`）。

## 安装与使用

依赖安装和命令用法与 `runner/` 一致，只是在 `runner2/` 下执行：

```bash
cd runner2
npm install
npx playwright install chromium

# 扫码登录第二账号
HWCLOUD_ACCOUNT=acct2 npm run login

# 每日 / 每周任务（脚本内已默认指向 acct2）
bash scripts/daily-run.sh
bash scripts/weekly-run.sh
bash scripts/refresh-points.sh
```

配置第二账号 GitCode PAT：

```bash
bash control/gitcode-token-set.sh acct2 <第二账号的GitCode_PAT>
```

## 代码同步

不要只改 `runner2/scripts/` 里的业务逻辑。日常改动统一改 `runner/scripts/`，改完用同步脚本对齐：

```bash
bash runner/scripts/code-sync.sh check
bash runner/scripts/code-sync.sh apply
```

账号名、端口和路径等差异项由同步脚本白名单保留，不会被覆盖。完整说明见根目录 [README.md](../README.md) 与 [MAINTAINING.md](../MAINTAINING.md)。
