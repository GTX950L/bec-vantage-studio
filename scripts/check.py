# -*- coding: utf-8 -*-
"""
提交前 / CI 用的轻量自检（不依赖第三方库）。

用法：python scripts/check.py
检查项：
  1. 词库：本地抽取条数、每个词条都有中文释义
  2. 写作范文：词数落在 40–50 / 120–140 区间
  3. 阅读 Part 2：每个空都有答案与解析，答案字母都在选项内
  4. 口语 Part 2：话题数 > 0
  5. assets/data.js 存在且包含 window.BEC_DATA
"""
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LOCAL = os.path.join(ROOT, "data", "local")
SRC = os.path.join(ROOT, "data", "source")
BUNDLE = os.path.join(ROOT, "assets", "data.js")

errors = []


def load(path):
    with open(path, encoding="utf-8") as fh:
        return json.load(fh)


def words(text):
    return len(re.findall(r"[A-Za-z0-9][A-Za-z0-9'\u2019\-]*", text))


def main():
    vocab = load(os.path.join(LOCAL, "vocab.json"))
    core = load(os.path.join(SRC, "vocab_core.json"))
    expl = load(os.path.join(SRC, "vocab_exam_phrases.json"))
    missing = []
    for it in vocab:
        zh = ""
        if it["cat"] == "core":
            zh = (core["n"] if it.get("kind") == "n" else core["v"]).get(it["en"], "")
        elif it["cat"] == "exam":
            zh = expl.get(it["en"], "")
        else:
            zh = it.get("zh", "")
        if not zh:
            missing.append(it["en"])
    if missing:
        errors.append("词库缺中文释义 %d 条：%s" % (len(missing), missing[:5]))
    print("词库：%d 条，缺释义 %d 条" % (len(vocab), len(missing)))

    writing = load(os.path.join(SRC, "writing.json"))
    for m in writing["models"]:
        n = words(m["answer"])
        lo, hi = (40, 50) if m["part"] == 1 else (120, 140)
        if not (lo <= n <= hi):
            errors.append("范文 %s 词数 %d 不在 %d–%d" % (m.get("id", "?"), n, lo, hi))
        print("范文 part%d %-8s %3d 词 %s" % (m["part"], m.get("kind", ""), n, "OK" if lo <= n <= hi else "OUT"))

    reading = load(os.path.join(SRC, "reading.json"))["exercise"]
    letters = set(o[0] for o in reading["options"])
    gaps = []
    for para in reading["paragraphs"]:
        for tok in para:
            if isinstance(tok, dict) and not tok.get("example"):
                gaps.append(tok["gap"])
    ans = reading["answers"]
    for g in gaps:
        if g not in ans:
            errors.append("阅读空 (%s) 没有答案" % g)
        elif ans[g] not in letters:
            errors.append("阅读空 (%s) 答案 %s 不在选项内" % (g, ans[g]))
        if g not in reading.get("explain", {}):
            errors.append("阅读空 (%s) 没有解析" % g)
    print("阅读 Part 2：%d 个空，答案 %s，选项 %d 个" % (len(gaps), "".join(ans.get(g, "?") for g in gaps), len(letters)))

    speaking = load(os.path.join(SRC, "speaking.json"))
    if not speaking.get("part2"):
        errors.append("口语 Part 2 话题为空")
    print("口语：Part 1 %d 组，Part 2 %d 题，Part 3 %d 任务" % (
        len(speaking.get("part1", [])), len(speaking.get("part2", [])), len(speaking.get("part3", []))))

    if not os.path.exists(BUNDLE):
        errors.append("缺少 assets/data.js，请运行 python scripts/build_data.py")
    else:
        head = open(BUNDLE, encoding="utf-8").read(64)
        if "window.BEC_DATA" not in head:
            errors.append("assets/data.js 不是 build_data.py 生成的格式")
        print("data.js：%.1f KB" % (os.path.getsize(BUNDLE) / 1024.0))

    if errors:
        print("\nFAILED:")
        for e in errors:
            print(" -", e)
        return 1
    print("\nALL CHECKS PASSED")
    return 0


if __name__ == "__main__":
    sys.exit(main())
