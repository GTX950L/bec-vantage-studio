# -*- coding: utf-8 -*-
"""
把 data/source/*.json（全部为原创自编内容）构建为 assets/data.js（window.BEC_DATA）。

数据源（全部在仓库内，不依赖任何本地抽取文件）：
  vocab.json      词库 3619 条（7 类：core / phrase / dept / job / exam / topic / theme）
  learning.json   词条学习解析（音标 / 构词拆解 / 形近易混词 / 例句），按词条 id 索引
  route.json      学习路线 18 课（自编讲义 + 小练）
  reading.json    阅读模拟套，每套 5 个 Part 共 45 题
  listening.json  听力模拟套（自编文本，浏览器语音合成播放）
  writing.json    写作题目与范文
  speaking.json   口语三个部分
  exam.json       考试地图（公开事实信息，标注出处）

用法：python scripts/build_data.py
"""
import json
import os
import re
import sys
import zlib

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "data", "source")
OUT = os.path.join(ROOT, "assets", "data.js")
OUT_LEARNING = os.path.join(ROOT, "assets", "learning.js")

THEME_ORDER = ["work", "org", "finance", "bank", "trade", "sales", "mkt", "prod",
               "office", "tech", "travel", "law", "econ", "gen"]
TOPIC_ORDER = ["culture", "hr", "ma", "marketing", "finance"]
CAT_ORDER = ["core", "phrase", "dept", "job", "exam", "topic", "theme"]
POS_OK = {"n", "v", "adj", "adv", "phr", "phr v", "abbrev", "prep", "conj", "pron", "num", "det", "aux", "int"}


def load(name):
    with open(os.path.join(SRC, name), encoding="utf-8") as fh:
        return json.load(fh)


def words(text):
    return len(re.findall(r"[A-Za-z0-9][A-Za-z0-9'’\-]*", text))


def build_vocab(vocab):
    problems = []
    ok_cats = set(CAT_ORDER)
    for x in vocab:
        if not x.get("id") or not x.get("en") or not x.get("zh"):
            problems.append(("missing", x.get("id"), x.get("en")))
            continue
        if x.get("cat") not in ok_cats:
            problems.append(("cat", x.get("en"), x.get("cat")))
        if x.get("cat") == "theme":
            if x.get("topic") not in THEME_ORDER:
                problems.append(("topic", x.get("en"), x.get("topic")))
        if x.get("origin") != "原创":
            problems.append(("origin", x.get("en"), x.get("origin")))
        if x.get("pos") and x.get("cat") != "core" and x.get("pos") not in POS_OK:
            # 兼容 "n/v"、"adj/adv" 这类简写
            if not all(p.strip() in POS_OK for p in x["pos"].split("/")):
                problems.append(("pos", x.get("en"), x.get("pos")))

    def n_of(cat, kind=None):
        return sum(1 for x in vocab if x["cat"] == cat and (kind is None or x.get("kind") == kind))

    groups = {
        "core_n": {"label": "核心名词", "cat": "core", "kind": "n", "count": n_of("core", "n")},
        "core_v": {"label": "核心动词", "cat": "core", "kind": "v", "count": n_of("core", "v")},
        "phrase": {"label": "常用短语", "cat": "phrase", "count": n_of("phrase")},
        "dept": {"label": "部门与职位", "cat": "dept", "count": n_of("dept") + n_of("job")},
        "topic": {"label": "阅读主题词汇", "cat": "topic", "count": n_of("topic")},
        "exam": {"label": "高频短语", "cat": "exam", "count": n_of("exam")},
        "theme": {"label": "商务主题词", "cat": "theme", "count": n_of("theme")},
    }

    labels = {}
    for x in vocab:
        if x["cat"] == "theme" and x.get("topic") and x.get("topicLabel"):
            labels[x["topic"]] = x["topicLabel"]
    themes = []
    for k in THEME_ORDER:
        c = sum(1 for x in vocab if x["cat"] == "theme" and x.get("topic") == k)
        if c:
            themes.append({"key": k, "label": labels.get(k, k), "count": c})
    for x in vocab:  # 不在固定顺序表里的主题兜底排到后面
        if x["cat"] == "theme" and x.get("topic") not in THEME_ORDER:
            c = sum(1 for v in vocab if v["cat"] == "theme" and v.get("topic") == x["topic"])
            themes.append({"key": x["topic"], "label": x.get("topicLabel", x["topic"]), "count": c})
    tlabels = {}
    for x in vocab:
        if x["cat"] == "topic":
            tlabels[x.get("topic", "")] = x.get("topicLabel", x.get("topic", ""))
    topics = [{"key": k, "label": tlabels.get(k, k), "count": sum(1 for x in vocab if x["cat"] == "topic" and x.get("topic") == k)} for k in TOPIC_ORDER]
    for x in vocab:
        if x["cat"] == "topic" and x.get("topic") not in TOPIC_ORDER:
            topics.append({"key": x["topic"], "label": tlabels.get(x["topic"], x["topic"]), "count": sum(1 for v in vocab if v["cat"] == "topic" and v.get("topic") == x["topic"])})
    return groups, themes, topics, problems, labels


def build_learning(learning, vocab):
    """校验词条学习解析（learning.json）并返回统计。

    结构：{ 词条 id: { ipa?, brk?, near?, ex: [ { en, zh?, src } ] } }
      ipa   英式音标，形如 /ˈɪntrəst/
      brk   构词拆解或短语逐词释义：[[type, text, gloss], ...]，type ∈ pre / root / suf / word
      near  形近 / 易混词：[{ id, en, tag }]，id 必须能在词库里找到
      syn   近义词：[{ id, en }]，id 必须能在词库里找到，且不能是词条自身
      ex    例句：至少 1 条，en 非空；zh 只在自编例句里出现；src 为出处标签
    """
    problems = []
    ids = set(x["id"] for x in vocab)
    if not isinstance(learning, dict):
        return [("learning", "not-object")], {}
    missing = [x["id"] for x in vocab if x["id"] not in learning]
    extra = [k for k in learning if k not in ids]
    if missing:
        problems.append(("learning-missing", len(missing), missing[:5]))
    if extra:
        problems.append(("learning-extra", len(extra), extra[:5]))
    brk_types = {"pre", "root", "suf", "word"}
    stat = {"ipa": 0, "brk": 0, "near": 0, "syn": 0, "ex": 0, "exEntries": 0}
    for k, L in learning.items():
        if not isinstance(L, dict):
            problems.append(("learning-entry", k))
            continue
        ipa = L.get("ipa")
        if ipa is not None:
            if not (isinstance(ipa, str) and len(ipa) > 2 and ipa.startswith("/") and ipa.endswith("/")):
                problems.append(("learning-ipa", k, ipa))
            else:
                stat["ipa"] += 1
        else:
            problems.append(("learning-ipa-missing", k))
        brk = L.get("brk")
        if brk is not None:
            if not isinstance(brk, list) or not brk:
                problems.append(("learning-brk", k))
            else:
                for part in brk:
                    if not (isinstance(part, list) and len(part) == 3 and part[0] in brk_types
                            and isinstance(part[1], str) and part[1].strip()
                            and isinstance(part[2], str) and part[2].strip()):
                        problems.append(("learning-brk-part", k, part))
                stat["brk"] += 1
        near = L.get("near")
        if near is not None:
            if not isinstance(near, list) or not near:
                problems.append(("learning-near", k))
            else:
                for n in near:
                    if not isinstance(n, dict) or n.get("id") not in ids or not n.get("en") or not n.get("tag"):
                        problems.append(("learning-near-item", k, n))
                stat["near"] += 1
        syn = L.get("syn")
        if syn is not None:
            if not isinstance(syn, list) or not syn:
                problems.append(("learning-syn", k))
            else:
                seen = set()
                for s in syn:
                    if (not isinstance(s, dict) or s.get("id") not in ids or not s.get("en")
                            or s.get("id") == k or s.get("id") in seen):
                        problems.append(("learning-syn-item", k, s))
                    else:
                        seen.add(s.get("id"))
                stat["syn"] += 1
        ex = L.get("ex")
        if not isinstance(ex, list) or not ex:
            problems.append(("learning-ex-missing", k))
        else:
            if len(ex) > 3:
                problems.append(("learning-ex-too-many", k, len(ex)))
            for e in ex:
                if not isinstance(e, dict) or not str(e.get("en", "")).strip() or not str(e.get("src", "")).strip():
                    problems.append(("learning-ex-item", k, e))
                elif len(str(e["en"])) > 320:
                    problems.append(("learning-ex-long", k, len(str(e["en"]))))
            stat["ex"] += len(ex)
            stat["exEntries"] += 1
    return problems, stat


def parse_answer_key(ans):
    """把听力填空的参考答案归一化：小写、去空格、去尾部句点。"""
    s = str(ans).lower().strip().rstrip(".")
    s = re.sub(r"\s+", " ", s)
    return s


def build_listening(listening):
    problems = []
    for st in listening["sets"]:
        qn = 0
        for part in st["parts"]:
            t = part["type"]
            if t == "fill":
                for rec in part["recordings"]:
                    for it in rec["items"]:
                        qn += 1
                        if not it.get("ans"):
                            problems.append((st["id"], "fill", it.get("n")))
                        if not it.get("why"):
                            problems.append((st["id"], "fill-why", it.get("n")))
            elif t == "match":
                # 真考版式：两项任务（Task One / Task Two），每项 5 位说话人 × 8 个选项 A–H（3 个用不上）
                ids = [s["id"] for s in part["speakers"]]
                idset = set(ids)
                letters = list("ABCDEFGH")
                tasks = part.get("tasks", [])
                if len(tasks) != 2:
                    problems.append((st["id"], "match-tasks", len(tasks)))
                for tk in tasks:
                    opts = tk.get("options", [])
                    if [o[0] for o in opts] != letters:
                        problems.append((st["id"], "match-options", tk.get("label"), [o[0] for o in opts]))
                    if any(not str(o[1]).strip() for o in opts):
                        problems.append((st["id"], "match-option-text", tk.get("label")))
                    ans = tk.get("answers", {})
                    if sorted(ans.keys()) != sorted(idset):
                        problems.append((st["id"], "match-ans-keys", tk.get("label"), sorted(ans.keys())))
                    vals = [ans.get(k) for k in ids]
                    if len(set(vals)) != len(vals):
                        problems.append((st["id"], "match-ans-dup", tk.get("label")))
                    if sum(1 for x in vals if x in letters) != len(ids):
                        problems.append((st["id"], "match-ans-range", tk.get("label"), vals))
                    if len(set(x for x in vals if x in letters)) != len(ids) or len(ids) != 5:
                        problems.append((st["id"], "match-ans-used", tk.get("label"), vals))
                    whys = tk.get("whys", {})
                    for k in ids:
                        qn += 1
                        if ans.get(k) not in letters:
                            problems.append((st["id"], "match", tk.get("label"), k, ans.get(k)))
                        if not whys.get(k):
                            problems.append((st["id"], "match-why", tk.get("label"), k))
            elif t == "mcq":
                for it in part["items"]:
                    qn += 1
                    if not (0 <= it.get("a", -1) < len(it.get("opts", []))):
                        problems.append((st["id"], "mcq", it.get("n")))
                    if not it.get("why"):
                        problems.append((st["id"], "mcq-why", it.get("n")))
        st["questionCount"] = qn
    return problems


def _opt_rng(seed):
    """线性同余发生器：只用于把 4 个选项洗牌，结果与平台、Python 版本无关。"""
    state = [seed & 0xFFFFFFFF]

    def nxt(n):
        state[0] = (1664525 * state[0] + 1013904223) & 0xFFFFFFFF
        return (state[0] >> 16) % n

    return nxt


def shuffle_choice_items(items, seed_text, used_seqs):
    """对四选一题目（阅读 Part 3 mcq / Part 4 cloze）做确定性重排。

    - 每道题的整组选项一起洗牌并同步答案下标，选项内容本身不变；
    - 各选项作为答案的出现次数尽量均衡（均分后最多差 1），避免全卷答案集中在某个字母；
    - 整套答案序列在全站内不得与其它套重复（used_seqs 跨套共享）；
    - 种子由套号 + Part 号经 crc32 得出，重复构建结果一致，失败尝试次数加 7919 递增。
    """
    total = len(items)
    lo = total // 4
    hi = lo + (1 if total % 4 else 0)
    base = zlib.crc32(seed_text.encode("utf-8"))
    for attempt in range(100000):
        rng = _opt_rng(base + attempt * 7919)
        plan, seq = [], []
        for it in items:
            n = len(it["opts"])
            perm = list(range(n))
            for i in range(n - 1, 0, -1):
                j = rng(i + 1)
                perm[i], perm[j] = perm[j], perm[i]
            na = perm.index(it["a"])
            plan.append((perm, na))
            seq.append(na)
        counts = [seq.count(k) for k in range(4)]
        key = "".join("ABCD"[k] for k in seq)
        if all(lo <= c <= hi for c in counts) and key not in used_seqs:
            for it, (perm, na) in zip(items, plan):
                it["opts"] = [it["opts"][i] for i in perm]
                it["a"] = na
            used_seqs.add(key)
            return key
    problems = [("shuffle-failed", seed_text)]
    return None


def build_reading(reading):
    problems = []
    used_cloze, used_mcq = set(), set()
    sets = reading.get("sets", [])
    if not sets:
        problems.append(("reading", "no-sets"))
    for st in sets:
        sid = st.get("id")
        parts = st.get("parts", [])
        if len(parts) != 5:
            problems.append((sid, "part-count", len(parts)))
        nq = 0
        for part in parts:
            tag = "%s/%s" % (sid, part.get("key"))
            t = part["type"]
            if t == "match":
                ids = set(x["id"] for x in part["texts"])
                for it in part["items"]:
                    if it.get("ans") not in ids:
                        problems.append((tag, "match", it.get("n")))
                    if not it.get("why"):
                        problems.append((tag, "why", it.get("n")))
                nq += len(part["items"])
            elif t == "gaps":
                opts = set(o[0] for o in part["options"])
                gaps = []
                for para in part["paragraphs"]:
                    for tok in para:
                        if isinstance(tok, dict) and "gap" in tok:
                            gaps.append(str(tok["gap"]))
                if sorted(gaps) != sorted(part["answers"].keys()):
                    problems.append((tag, "gaps-mismatch", gaps, sorted(part["answers"].keys())))
                for k, v in part["answers"].items():
                    if v not in opts:
                        problems.append((tag, "gap-ans", k, v))
                    if not part.get("explain", {}).get(k):
                        problems.append((tag, "gap-why", k))
                nq += len(gaps)
            elif t == "mcq":
                for it in part["items"]:
                    if not (0 <= it.get("a", -1) < len(it.get("opts", []))):
                        problems.append((tag, "mcq", it.get("n")))
                    if not it.get("why"):
                        problems.append((tag, "why", it.get("n")))
                if all(len(it.get("opts", [])) == 4 and 0 <= it.get("a", -1) < 4 for it in part["items"]):
                    if shuffle_choice_items(part["items"], tag, used_mcq) is None:
                        problems.append((tag, "shuffle-failed"))
                nq += len(part["items"])
            elif t == "cloze":
                # body 允许写成扁平 token 序列（段落之间是两个相邻字符串），这里统一折成段落数组
                body = part["body"]
                if body and not isinstance(body[0], list):
                    paras, cur, prev_str = [], [], False
                    for tok in body:
                        is_str = isinstance(tok, str)
                        if is_str and prev_str:
                            if cur:
                                paras.append(cur)
                            cur = []
                        cur.append(tok)
                        prev_str = is_str
                    if cur:
                        paras.append(cur)
                    part["body"] = paras
                gaps = []
                for para in part["body"]:
                    for tok in para:
                        if isinstance(tok, dict) and "gap" in tok:
                            gaps.append(tok["gap"])
                ns = [it["n"] for it in part["items"]]
                if gaps != ns:
                    problems.append((tag, "cloze-gaps", gaps, ns))
                for it in part["items"]:
                    if len(it.get("opts", [])) != 4 or not (0 <= it.get("a", -1) < 4):
                        problems.append((tag, "cloze-opt", it.get("n")))
                    if not it.get("why"):
                        problems.append((tag, "cloze-why", it.get("n")))
                if all(len(it.get("opts", [])) == 4 and 0 <= it.get("a", -1) < 4 for it in part["items"]):
                    if shuffle_choice_items(part["items"], tag, used_cloze) is None:
                        problems.append((tag, "shuffle-failed"))
                nq += len(ns)
            elif t == "correct":
                for it in part["items"]:
                    if "ans" not in it or not it.get("why"):
                        problems.append((tag, "correct", it.get("n")))
                    if it["ans"] and it["ans"].lower() not in it["text"].lower().split():
                        # 允许标点相邻的情况，做一次宽松判断
                        if not re.search(r"\b" + re.escape(it["ans"]) + r"\b", it["text"], re.I):
                            problems.append((tag, "correct-word", it.get("n"), it["ans"]))
                nq += len(part["items"])
            else:
                problems.append((tag, "type", t))
        st["questionCount"] = nq
    return problems


def build_route(route):
    problems = []
    keys = set()
    for i, l in enumerate(route["lessons"], 1):
        l["idx"] = i
        if l["key"] in keys:
            problems.append(("route-dup", l["key"]))
        keys.add(l["key"])
        if l.get("theme") not in THEME_ORDER:
            problems.append(("route-theme", l["key"], l.get("theme")))
        if len(l.get("exprs", [])) < 4 or len(l.get("examples", [])) < 1 or len(l.get("quiz", [])) < 1:
            problems.append(("route-content", l["key"]))
        for q in l.get("quiz", []):
            if not (0 <= q.get("a", -1) < len(q.get("opts", []))):
                problems.append(("route-quiz", l["key"], q.get("q")))
            if not q.get("why"):
                problems.append(("route-quiz-why", l["key"]))
        # 选项位置做确定性轮换：源数据里正确答案都写在第一个，直接输出会让「永远选第一个」也能全对。
        # 轮换量由课序号与题序号决定，每次构建结果一致；解析文字不引用选项字母，不受影响。
        for qi, q in enumerate(l.get("quiz", [])):
            opts = q.get("opts", [])
            n = len(opts)
            if n > 1:
                k = (i + qi) % n
                q["opts"] = opts[k:] + opts[:k]
                q["a"] = (q["a"] - k) % n
    return problems


def main():
    vocab = load("vocab.json")
    groups, themes, topics, vprob, _ = build_vocab(vocab)
    learning = load("learning.json")
    lnprob, lnstat = build_learning(learning, vocab)
    route = load("route.json")
    rprob = build_route(route)
    reading = load("reading.json")
    rdprob = build_reading(reading)
    listening = load("listening.json")
    lprob = build_listening(listening)
    exam = load("exam.json")
    writing = load("writing.json")
    speaking = load("speaking.json")

    for m in writing["models"]:
        m["words"] = words(m["answer"])
        lo, hi = (40, 50) if m["part"] == 1 else (120, 140)
        m["inRange"] = lo <= m["words"] <= hi

    # 学习解析体积大（约 1 MB），拆成 assets/learning.js 按需加载；data.js 只放统计数给词库页展示。
    learning_meta = {
        "count": len(learning),
        "ipa": sum(1 for v in learning.values() if isinstance(v, dict) and v.get("ipa")),
        "brk": sum(1 for v in learning.values() if isinstance(v, dict) and v.get("brk")),
        "near": sum(1 for v in learning.values() if isinstance(v, dict) and v.get("near")),
        "syn": sum(1 for v in learning.values() if isinstance(v, dict) and v.get("syn")),
        "ex": sum(len(v.get("ex") or []) for v in learning.values() if isinstance(v, dict)),
        "exZh": sum(1 for v in learning.values() if isinstance(v, dict) for e in (v.get("ex") or []) if e.get("zh")),
        "file": "assets/learning.js",
    }

    data = {
        "meta": exam["meta"],
        "papers": exam["papers"],
        "schedule": exam["schedule"],
        "links": exam["links"],
        "vocab": vocab,
        "learningMeta": learning_meta,
        "groups": groups,
        "vocabThemes": themes,
        "vocabTopics": topics,
        "route": {"lessons": route["lessons"], "unitCount": len(route["lessons"])},
        "writing": writing,
        "speaking": speaking,
        "reading": {
            "sets": reading["sets"],
            "proofreadTips": reading["proofreadTips"],
            "tips": reading["tips"],
            "setCount": len(reading["sets"]),
            "questionCount": sum(s["questionCount"] for s in reading["sets"]),
        },
        "listening": {
            "method": listening["method"],
            "notes": listening["notes"],
            "resources": listening["resources"],
            "sets": listening["sets"],
            "setCount": len(listening["sets"]),
            "questionCount": sum(s["questionCount"] for s in listening["sets"]),
        },
        "generatedBy": "scripts/build_data.py",
    }

    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as fh:
        fh.write("window.BEC_DATA = ")
        json.dump(data, fh, ensure_ascii=False, separators=(",", ":"))
        fh.write(";\n")
    with open(OUT_LEARNING, "w", encoding="utf-8") as fh:
        fh.write("window.BEC_LEARNING = ")
        json.dump(learning, fh, ensure_ascii=False, separators=(",", ":"))
        fh.write(";\n")

    ids = [x["id"] for x in vocab]
    from collections import Counter
    c = Counter(x["cat"] for x in vocab)
    dup_ids = [k for k, v in Counter(ids).items() if v > 1]
    print("data.js:", round(os.path.getsize(OUT) / 1024.0, 1), "KB")
    print("learning.js:", round(os.path.getsize(OUT_LEARNING) / 1024.0, 1), "KB (按需加载)")
    print("vocab:", len(vocab), dict(c))
    print("  groups:", {k: v["count"] for k, v in groups.items()})
    print("  themes:", len(themes), "topics:", len(topics), "dup ids:", dup_ids[:5])
    print("learning: 音标 %d · 构词/逐词拆解 %d · 形近易混 %d · 近义词 %d · 例句 %d 条（%d 条词条）" % (
        lnstat["ipa"], lnstat["brk"], lnstat["near"], lnstat["syn"], lnstat["ex"], lnstat["exEntries"]))
    print("route:", len(route["lessons"]), "lessons; quiz items:", sum(len(l["quiz"]) for l in route["lessons"]))
    print("reading:", len(reading["sets"]), "sets;", data["reading"]["questionCount"], "questions; per set:", [s["questionCount"] for s in reading["sets"]])
    print("listening:", len(listening["sets"]), "sets;", data["listening"]["questionCount"], "questions")
    for m in writing["models"]:
        print("model", m["part"], m["kind"], "words:", m["words"], "OK" if m["inRange"] else "OUT OF RANGE")
    problems = vprob + rprob + rdprob + lprob + lnprob
    if problems:
        print("!! problems:", len(problems))
        for p in problems[:30]:
            print("  ", p)
    return 0 if not problems else 1


if __name__ == "__main__":
    sys.exit(main())
