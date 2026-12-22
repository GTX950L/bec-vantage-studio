# BEC 中级备考工作台 · BEC Vantage Studio

剑桥商务英语 BEC 中级（B2 Business Vantage）的**纯静态单页备考工具**。所有内容都在页面里，打开浏览器就能学，不需要安装、不需要后端、不依赖任何本地网盘资料。

- 在线地址：<https://gtx950l.github.io/bec-vantage-studio/>
- 仓库：<https://github.com/GTX950L/bec-vantage-studio>

## 它解决什么

BEC 中级四卷各占 25%，但多数人手里只有零散资料：词汇表好几份、视频课目录、真题精讲、听力文件夹，互相不串联。这个工作台把它们整理成一条可以每天推进的路线，并且在公司电脑上也能直接打开：

| 模块 | 内容 | 数据量 |
|---|---|---|
| 总览 | 考试倒计时（可改目标日期）、总体进度、今日建议任务 | — |
| 考试地图 | 阅读 / 写作 / 听力 / 口语四卷 13 个 Part 的题型、步骤、坑点；2026 年官方时间与报名入口 | 4 卷 · 13 Part |
| 学习路线 | 18 个课程单元的导读：简介、要点、对应考试 Part、关联词汇；可勾选完成并跳到对应主题词 | 18 单元 / 87 讲 |
| 词库 | 本地 8 份词表全部并入并清洗拼写，补齐中文释义；分类筛选、主题筛选、中英搜索、列表 / 卡片自测、标记掌握 | 802 条 |
| 写作工坊 | 5 类格式模板、12 组句型、5 篇范文、6 道 45 分钟计时练习（实时词数校验，40–50 / 120–140） | 6 题 |
| 口语工坊 | Part 1 问答 14 组、Part 2 话题卡 37 题（60 秒计时 + 四步框架 + 样例）、Part 3 双人讨论 4 题、四维自评 | 37 题 |
| 阅读训练 | Part 2 补句填空一篇（5 空，即时对答案 + 逐空定位解析）、改错题常考多余词 12 类 | 1 篇 · 5 空 |
| 听力资源 | 三部分题型说明、精听五步法、考场提醒、官方样题链接；本地 8 套 292 条 track 的**文件名清单** | 292 条 |

## 怎么用

1. 打开在线地址即可，无需登录。
2. 学习进度（已掌握词、已完成单元、写作草稿、口语打卡）保存在**本机浏览器的 localStorage**（键名 `becVantage.v1`）。换电脑、换浏览器不同步；清除浏览器数据会丢失。
3. 公司电脑能上网就能用；内网限制时可把仓库下载后在本地双击 `index.html` 打开（同样可用，进度也只存在本机）。
4. 考试日期：默认按 2027 年 5 月下旬预填；2027 年官方日期公布后在「总览」里改成实际日期即可。

## 目录结构

```
index.html                 页面骨架（header / tabs / main / footer）
assets/style.css           浅色主题样式（品牌蓝渐变 + 卡片）
assets/data.js             由 scripts/build_data.py 生成的数据包（window.BEC_DATA），不手改
assets/app.js              单页应用逻辑（无依赖 IIFE，localStorage 持久化）
data/local/vocab.json      B 盘词表抽取结果（英文 + 中文 + 分类 + 来源）
data/local/media.json      B 盘视频 / 听力目录索引（仅文件名与大小，不含媒体）
data/source/*.json         自编与公开整理的结构化内容（考试地图、写作、口语、阅读、路线导读、词库释义）
scripts/extract_local.py   读取本地资料目录 → data/local/*.json
scripts/build_data.py      合并 data/local + data/source → assets/data.js
scripts/check.py           提交前 / CI 自检（词库释义、范文词数、阅读答案、数据包存在）
.github/workflows/pages.yml push 到 main 后自动校验并部署 GitHub Pages
```

## 重新生成数据

```bash
# 1) 从本地资料目录重新抽取（需要 B 盘资料；没有可跳过，沿用已提交的 data/local）
python scripts/extract_local.py "B:/BEC/BEC学习"

# 2) 合并生成 assets/data.js（依赖 openpyxl、xlrd 仅在步骤 1 用到）
python scripts/build_data.py

# 3) 自检
python scripts/check.py
```

`check.py` 是 CI 的第一道门：词库 802 条全部有中文释义、5 篇范文词数全部落在要求区间、阅读 5 个空都有答案和解析、`assets/data.js` 存在，才允许部署。

## 内容来源与口径

- **考试结构、时长、分值、通过线、报名时间**：剑桥大学英语考评部 B2 Business Vantage 公开考试说明，以及教育部教育考试院（NEEA）BEC 报名网站（<https://bec.neea.cn>）2026 年考试安排公告。BEC 自 2025 年起改为每年一次（5 月）。**2027 年具体日期官方尚未公布**，页面中按往年惯例预填并允许修改。
- **词库 802 条**：本地 8 份词表（100 核心名词、100 核心动词、常用短语 121、部门与职位 40、阅读主题词汇 234、真题常用短语 207）。中文释义由 `data/source/vocab_core.json` 与 `vocab_exam_phrases.json` 补齐；原表明显拼写错误（如 `annual reort`、`point of lie`）在 `extract_local.py` 的 `TYPO` 表中修正，原始文件未改动。
- **路线导读、口语题、写作范文、阅读练习**：依据本地《BEC 中级真题精讲》补充文档整理改写，并对照剑桥公开样题题型；范文与例句为本站自编，不复制真题原文。
- **音频 / 视频**：受版权与体积限制，仓库和页面**不包含**任何 mp4 / mp3 / pdf / doc 文件，只保留文件名清单用于对照选材料。听力音频请使用个人持有的本地资料或剑桥官方样题页。

## 免责声明

非剑桥官方产品，与 Cambridge University Press & Assessment、教育部教育考试院无关联；"BEC" 为相关机构商标。本站内容仅供个人备考学习使用，不构成报名或考试承诺，考试日期与费用请以官网为准。

## License

代码与自编内容采用 MIT License；引用的官方考试说明与商标归各自权利人所有。
