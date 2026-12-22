# -*- coding: utf-8 -*-
"""
把 data/local/*.json（本地抽取）与 data/source/*.json（公开内容）合并为
assets/data.js（window.BEC_DATA）。

用法：python scripts/build_data.py
"""
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LOCAL = os.path.join(ROOT, "data", "local")
SRC = os.path.join(ROOT, "data", "source")
OUT = os.path.join(ROOT, "assets", "data.js")

TOPIC_LABEL = {
    "culture": "公司文化",
    "hr": "人力资源",
    "ma": "公司并购",
    "marketing": "市场营销",
    "finance": "年报与财务",
}


def load(path):
    with open(path, encoding="utf-8") as fh:
        return json.load(fh)


def words(text):
    return len(re.findall(r"[A-Za-z0-9][A-Za-z0-9'’\-]*", text))


def main():
    local_vocab = load(os.path.join(LOCAL, "vocab.json"))
    media = load(os.path.join(LOCAL, "media.json"))
    core = load(os.path.join(SRC, "vocab_core.json"))
    expl = load(os.path.join(SRC, "vocab_exam_phrases.json"))

    # 1) 词库：补全中文释义
    vocab = []
    missing = []
    for it in local_vocab:
        if it["cat"] == "core":
            d = core["n"] if it.get("kind") == "n" else core["v"]
            it["zh"] = d.get(it["en"], "")
        elif it["cat"] == "exam":
            it["zh"] = expl.get(it["en"], "")
        if not it["zh"]:
            missing.append(it["en"])
        if it["cat"] == "topic":
            it["topicLabel"] = TOPIC_LABEL.get(it["topic"], it["topic"])
        vocab.append(it)

    groups = {
        "core_n": {"label": "核心名词 100", "cat": "core", "kind": "n"},
        "core_v": {"label": "核心动词 100", "cat": "core", "kind": "v"},
        "phrase": {"label": "常用短语 121", "cat": "phrase"},
        "dept": {"label": "部门与职位", "cat": "dept"},
        "job": {"label": "部门与职位", "cat": "job"},
        "topic": {"label": "阅读主题词汇 234", "cat": "topic"},
        "exam": {"label": "真题常用短语 207", "cat": "exam"},
    }

    # 2) 学习路线：媒体扫描 + 单元导读
    notes = load(os.path.join(SRC, "route_notes.json"))
    units = []
    for i, u in enumerate(media["units"], 1):
        n = notes.get(u["dir"], {})
        units.append({
            "idx": i,
            "dir": u["dir"],
            "title": n.get("title", u["dir"]),
            "en": n.get("en", ""),
            "summary": n.get("summary", ""),
            "points": n.get("points", []),
            "exam": n.get("exam", ""),
            "vocab": n.get("vocab", ""),
            "videos": len(u["files"]),
            "sizeMb": u["size_mb"],
            "files": u["files"],
        })

    # 3) 写作 / 口语 / 阅读 / 听力 / 考试地图
    exam = load(os.path.join(SRC, "exam.json"))
    writing = load(os.path.join(SRC, "writing.json"))
    speaking = load(os.path.join(SRC, "speaking.json"))
    reading = load(os.path.join(SRC, "reading.json"))
    listening = load(os.path.join(SRC, "listening.json"))

    # 4) 写作范文词数校验（Part 1: 40–50，Part 2: 120–140）
    for m in writing["models"]:
        m["words"] = words(m["answer"])
        lo, hi = (40, 50) if m["part"] == 1 else (120, 140)
        m["inRange"] = lo <= m["words"] <= hi

    data = {
        "meta": exam["meta"],
        "papers": exam["papers"],
        "schedule": exam["schedule"],
        "links": exam["links"],
        "vocab": vocab,
        "groups": groups,
        "route": {
            "units": units,
            "unitCount": len(units),
            "lessonCount": sum(u["videos"] for u in units),
            "sizeMb": round(sum(u["sizeMb"] for u in units), 1),
        },
        "writing": writing,
        "speaking": speaking,
        "reading": reading,
        "listening": {
            "method": listening["method"],
            "notes": listening["notes"],
            "resources": listening["resources"],
            "localSets": listening["localSets"],
            "media": media["listening_sets"],
            "mediaCount": sum(s["count"] for s in media["listening_sets"]),
        },
        "generatedBy": "scripts/build_data.py",
    }

    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as fh:
        fh.write("window.BEC_DATA = ")
        json.dump(data, fh, ensure_ascii=False, separators=(",", ":"))
        fh.write(";\n")

    # 统计
    from collections import Counter
    c = Counter((x["cat"], x.get("kind", ""), x.get("topic", "")) for x in vocab)
    print("data.js:", round(os.path.getsize(OUT) / 1024.0, 1), "KB")
    print("vocab:", len(vocab), "missing zh:", len(missing), missing[:10])
    print("  core n/v:", c[("core", "n", "")], c[("core", "v", "")])
    print("  phrase:", c[("phrase", "", "")], "dept:", c[("dept", "", "")], "job:", c[("job", "", "")])
    print("  topic:", sum(v for k, v in c.items() if k[0] == "topic"), {k[2]: v for k, v in c.items() if k[0] == "topic"})
    print("  exam:", c[("exam", "", "")])
    print("route:", len(units), "units,", sum(u["videos"] for u in units), "lessons")
    for m in writing["models"]:
        print("model", m["part"], m["kind"], "words:", m["words"], "OK" if m["inRange"] else "OUT OF RANGE")
    return 0 if not missing else 1


if __name__ == "__main__":
    sys.exit(main())
