/**
 * 任务目录：面板「手动运行」按钮可触发的任务清单。
 *
 * 设计要点：
 *   1) 每个任务声明自己的入口命令、超时、日志文件与「今日是否已完成」判据，
 *      面板只认这份声明，不在前端硬编码命令，避免两处漂移。
 *   2) 命令统一以 runner / runner2 目录为 cwd 执行，账号通过 HWCLOUD_ACCOUNT
 *      传给脚本——runner2 的脚本固定 acct2，漏传也不会退回主号。
 *   3) 单项任务之间互不依赖，可单独补跑；「完整每日流程」走 daily-run.sh。
 */

/** 两个部署（账号）共用的目录映射 */
import { runnerDirFor } from "./paths.mjs";

/**
 * 部署（账号）注册表。
 *
 * 路径按项目位置推导（见 paths.mjs），不再写死：
 * 早先写死 /root/hwcloud-grow 导致发布包会读写作者机器的路径
 * （2026-11-11 发布自检发现）。
 *
 * 可用 HWCLOUD_DEPLOYMENTS（JSON）覆盖，适配非常规布局。
 */
function discoverDeployments() {
  if (process.env.HWCLOUD_DEPLOYMENTS) {
    try {
      const j = JSON.parse(process.env.HWCLOUD_DEPLOYMENTS);
      const out = {};
      for (const [id, v] of Object.entries(j)) {
        out[id] = {
          id,
          label: v.label || id,
          runnerDir: v.runnerDir,
          logDir: v.logDir || `${v.runnerDir}/logs`,
          env: { HWCLOUD_ACCOUNT: id, ...(v.env || {}) },
        };
      }
      if (Object.keys(out).length) return out;
    } catch { /* 配置坏了就回退自动发现 */ }
  }
  const out = {};
  for (const id of ["main", "acct2"]) {
    const dir = runnerDirFor(id);
    out[id] = {
      id,
      label: id === "main" ? "账号 1" : "账号 2",
      runnerDir: dir,
      logDir: `${dir}/logs`,
      env: { HWCLOUD_ACCOUNT: id },
    };
  }
  return out;
}

export const DEPLOYMENTS = discoverDeployments();

/**
 * 单项任务定义。
 *   key        面板上的标识，同时作为状态文件名
 *   title      显示名
 *   desc       一句话说明
 *   script     入口（bash 或 node），相对 runnerDir
 *   timeoutMs  硬超时
 *   period     daily / weekly / monthly / once
 *   points     预计积分（展示用）
 *   probe      可选：判定「今日已完成」的方式（见 tasks.mjs 的 isDone）
 */
export const TASKS = [
  {
    key: "checkin",
    title: "每日签到",
    desc: "成长中心签到，每日 +10",
    script: ["node", "scripts/grow-v2-run.mjs", "checkin"],
    timeoutMs: 300000,
    period: "daily",
    points: 10,
  },
  {
    key: "devspace",
    title: "体验 AI DevSpace",
    desc: "CDP 真鼠标点开 DevSpace 并进入容器，每日 +30",
    script: ["node", "scripts/grow-v2-run.mjs", "devspace"],
    timeoutMs: 900000,
    period: "daily",
    points: 30,
  },
  {
    key: "harmony-view",
    title: "鸿蒙浏览案例",
    desc: "打开案例详情页浏览 30 秒，每日 +10",
    script: ["node", "scripts/grow-v2-run.mjs", "harmony-view"],
    timeoutMs: 420000,
    period: "daily",
    points: 10,
  },
  {
    key: "harmony-star",
    title: "鸿蒙 Star 仓库",
    desc: "绑定 GitCode 并 Star 案例仓，每日 +30",
    // harmony-daily.mjs 一个脚本同时做「浏览案例 +10」与「Star 仓库 +30」，
    // 两步各自判重，所以这里复用同一入口，只是单独触发时也把浏览一起做掉。
    script: ["node", "scripts/grow-v2-run.mjs", "harmony-star"],
    timeoutMs: 600000,
    period: "daily",
    points: 30,
  },
  {
    key: "cloudnative-daily",
    title: "AI 云原生实践案例",
    desc: "浏览 AI 云原生实践案例 30 秒并点开始实践，每日 +30",
    script: ["node", "scripts/grow-v2-run.mjs", "cloudnative-daily"],
    timeoutMs: 420000,
    period: "daily",
    points: 30,
  },
  {
    key: "full-weekly",
    title: "完整每周流程",
    desc: "一键跑完本周全部自动周任务（Agent Star 视库存 + Agent Issue + AI 云原生 Issue + 鸿蒙云端实践）",
    script: ["bash", "scripts/weekly-run.sh"],
    timeoutMs: 1800000,
    period: "weekly",
    points: 0,
  },
  {
    key: "agent-star",
    title: "Star Agent 代码仓",
    desc: "每周 Star 一个 Agent 开发实践中心代码仓，每周 +50（上游点完自动收手）",
    script: ["node", "scripts/grow-v2-run.mjs", "agent-star"],
    timeoutMs: 300000,
    period: "weekly",
    points: 50,
  },
  {
    key: "agent-issue",
    title: "Agent 仓提 Issue",
    desc: "每周给 Agent 开发实践中心代码仓提 Issue，每周 +60",
    script: ["node", "scripts/grow-v2-run.mjs", "agent-issue"],
    timeoutMs: 600000,
    period: "weekly",
    points: 60,
  },
  {
    key: "cloudnative-issue",
    title: "AI 云原生提 Issue",
    desc: "每周给 Lingxi-HandsOn/PracticeHub 提 Issue，每周 +60（需在云原生站单独授权 GitCode）",
    script: ["node", "scripts/grow-v2-run.mjs", "cloudnative-issue"],
    timeoutMs: 600000,
    period: "weekly",
    points: 60,
  },
  {
    key: "gallery",
    title: "展览馆作品",
    desc: "每月 +200，脚本直连发布；每日流程会在每月1~3日自动尝试",
    manualOnly: false,
    script: ["node", "scripts/grow-v2-run.mjs", "gallery"],
    timeoutMs: 900000,
    period: "monthly",
    points: 200,
  },
  {
    key: "refresh",
    title: "刷新积分数据",
    desc: "只读采集一次积分明细，更新看板",
    script: ["bash", "scripts/refresh-points.sh"],
    timeoutMs: 300000,
    period: "utility",
    points: 0,
  },
  {
    key: "harmony-practice",
    title: "鸿蒙云端编译实践",
    desc: "进入免费体验版 DevSpace 创建鸿蒙实践项目并核验到账，每周 +100（不消耗核时）",
    script: ["node", "scripts/grow-v2-run.mjs", "harmony-practice"],
    timeoutMs: 600000,
    period: "weekly",
    points: 100,
  },
  {key:"grape-star",title:"Star 开源项目 Grape",desc:"一次性 +50 · 先在 Agent 实践中心绑定 GitHub，再给 grape-dev/grape 点 Star 并核验",period:"once",points:50,manualOnly:true,script:[],timeoutMs:0},
  {key:"ict-signup",title:"ICT大赛报名",desc:"人工完成；涉及实名信息，不提供自动执行",period:"once",points:350,manualOnly:true,script:[],timeoutMs:0},
];

/**
 * 整套每日流程（与 cron 跑的是同一条链路）。
 * 单独列出，因为它的入口是 daily-run.sh 而不是某个单项脚本。
 */
export const FULL_DAILY = {
  key: "full-daily",
  // 完整流程现在也覆盖周任务与月任务（都带幂等，已做过会自己跳过）：
  //   签到/发文/DevSpace/鸿蒙 → 展览馆（月）→ Agent Star/Issue（周）→ 报告
  // 这样只要这个按钮/定时开关一开，当天该做的全套都会处理。
  title: "完整每日流程",
  desc: "签到 → DevSpace → 鸿蒙 → AI云原生（每日保底 110）；周/月独立调度；人工任务不执行",
  script: ["bash", "scripts/daily-run.sh"],
  timeoutMs: 3600000,
  period: "daily",
  points: 0,
};

export function taskByKey(key) {
  if (key === FULL_DAILY.key) return FULL_DAILY;
  return TASKS.find((t) => t.key === key) || null;
}
