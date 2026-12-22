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
    official = load(os.path.join(SRC, "vocab_official.json"))
    zhenti = load(os.path.join(SRC, "vocab_zhenti.json"))

    # 0) 对拍：同一拼写只保留一条（跨分类去重）
    seen_en = set()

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
        seen_en.add(it["en"].strip().lower())
        vocab.append(it)

    # 1a) 本地表内部同拼写重复：同一拼写只留一条（core 的 n/v 同形各留一条）；
    #     跨分类重复按 core > dept/job > phrase > exam > topic 的优先级保留
    PRIORITY = {"core": 0, "dept": 1, "job": 1, "phrase": 2, "exam": 3, "topic": 4}
    core_ens = set(x["en"].strip().lower() for x in vocab if x["cat"] == "core")
    best = {}
    for it in vocab:
        en = it["en"].strip().lower()
        if it["cat"] != "core" and en in core_ens:
            continue  # 与核心词同拼写的短语/主题词条目：保留核心词条
        key = (en, it.get("kind", "") if it["cat"] == "core" else "")
        cur = best.get(key)
        if cur is None or PRIORITY.get(it["cat"], 9) < PRIORITY.get(cur["cat"], 9):
            best[key] = it
    kept = set(id(x) for x in best.values())
    dropped = [x for x in vocab if id(x) not in kept]
    vocab = [x for x in vocab if id(x) in kept]
    seen_en = set(x["en"].strip().lower() for x in vocab)

    # 1b) 官方词表（剑桥 Business Preliminary Wordlist）
    #     原 PDF 中「(Am Eng) (n)」这类标注会把词性切碎，释义也有个别串义，这里统一订正
    OFFICIAL_FIX = {
        "apartment": {"pos": "n", "zh": "公寓，套房"},
        "bank": {"pos": "n & v"},
        "elevator": {"pos": "n", "zh": "电梯；升降机"},
        "highway": {"pos": "n", "zh": "公路，干道"},
        "mailbox": {"pos": "n"},
        "movie": {"pos": "n", "zh": "电影"},
        "north": {"pos": "adj, adv & n"},
        "retail": {"pos": "n & v"},
        "truck": {"pos": "n", "zh": "卡车，货车"},
    }
    for it in official:
        fx = OFFICIAL_FIX.get(it["en"].strip().lower())
        if fx:
            it.update(fx)
    for i, it in enumerate(official, 1):
        k = it["en"].strip().lower()
        if k in seen_en:
            continue
        seen_en.add(k)
        vocab.append({
            "id": "o%03d" % i, "cat": "official", "en": it["en"], "zh": it.get("zh", ""),
            "pos": it.get("pos", ""), "src": "官方词表 Business Preliminary",
        })
        if not it.get("zh"):
            missing.append(it["en"])

    # 1c) 真题高频词（真题集第五辑语料）
    for i, it in enumerate(zhenti, 1):
        k = it["en"].strip().lower()
        if k in seen_en:
            continue
        seen_en.add(k)
        vocab.append({
            "id": "z%03d" % i, "cat": "zhenti", "en": it["en"], "zh": it.get("zh", ""),
            "pos": it.get("pos", ""), "freq": it.get("freq", 0),
            "src": "真题集第五辑",
        })
        if not it.get("zh"):
            missing.append(it["en"])

    # 分组标签里的数字一律由数据生成，避免写死后与数据脱节
    def n_of(cat, kind=None):
        return sum(1 for x in vocab if x["cat"] == cat and (kind is None or x.get("kind") == kind))

    groups = {
        "core_n": {"label": "核心名词", "cat": "core", "kind": "n", "count": n_of("core", "n")},
        "core_v": {"label": "核心动词", "cat": "core", "kind": "v", "count": n_of("core", "v")},
        "phrase": {"label": "常用短语", "cat": "phrase", "count": n_of("phrase")},
        "dept": {"label": "部门与职位", "cat": "dept", "count": n_of("dept") + n_of("job")},
        "topic": {"label": "阅读主题词汇", "cat": "topic", "count": n_of("topic")},
        "exam": {"label": "真题常用短语", "cat": "exam", "count": n_of("exam")},
        "official": {"label": "官方词表", "cat": "official", "count": n_of("official")},
        "zhenti": {"label": "真题高频词", "cat": "zhenti", "count": n_of("zhenti")},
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
    print("  exam:", c[("exam", "", "")], "official:", c[("official", "", "")], "zhenti:", c[("zhenti", "", "")])
    print("  total entries:", len(vocab), "unique en:", len(seen_en))
    print("  merged duplicate spellings:", [(x["id"], x["en"], x["cat"]) for x in dropped])
    print("route:", len(units), "units,", sum(u["videos"] for u in units), "lessons")
    for m in writing["models"]:
        print("model", m["part"], m["kind"], "words:", m["words"], "OK" if m["inRange"] else "OUT OF RANGE")
    return 0 if not missing else 1


if __name__ == "__main__":
    sys.exit(main())
