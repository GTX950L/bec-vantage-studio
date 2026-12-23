# -*- coding: utf-8 -*-
"""
提交前 / CI 用的轻量自检（不依赖第三方库）。

用法：python scripts/check.py
检查项：
  1. 词库 data/source/vocab.json：条数、释义、id 唯一、origin 必填为「原创」、分类与主题合法
  1b. 词条学习解析 data/source/learning.json：每条词条都有音标与例句，拆解 / 形近词结构合法且 id 可查
  2. 写作范文：词数落在 40–50 / 120–140 区间
  3. 阅读：每套 5 个 Part 共 45 题，每个答案 / 解析齐全且选项合法
  4. 学习路线：18 课，每课有讲义、例句与小练，小练答案合法
  5. 听力：每套 3 个部分 30 题，答案 / 解析齐全；文本篇幅、P1 答案词数与数字读法、P2 答案字母分布、P3 正确项长度偏差
  5b. 阅读 / 听力进阶词表：每套 ≥4 条，词条不在本站词库且出现在对应正文
  6. 口语：Part 2 话题数 > 0 且每题 3 条思路点拨；Part 3 每个情景 2 个待决定问题 + 10 轮 A/B 示范对话 + 3 条互动动作；评分维度 4 项且各带练习提示
  7. assets/data.js 存在、格式正确、与数据源一致
  8. 禁词门禁：data/、页面与文档（README / NOTICE 等）中不得出现本地路径或第三方来源字样
"""
import collections
import json
import os
import re
import sys

from reading_units import reading_units

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "data", "source")
BUNDLE = os.path.join(ROOT, "assets", "data.js")
LEARNING_BUNDLE = os.path.join(ROOT, "assets", "learning.js")
APP = os.path.join(ROOT, "assets", "app.js")
THEMES = ["work", "org", "finance", "bank", "trade", "sales", "mkt", "prod",
          "office", "tech", "travel", "law", "econ", "gen"]
CATS = ["core", "phrase", "dept", "job", "exam", "topic", "theme"]
FORBID = ["B 盘", "B盘", "本地 BEC", "中级配套听力", "真题", "精讲", "官方词表",
          "有道", "百度", "media.json", "extract_local", "视频\\s*\\d+\\s*个", "\\d+(\\.\\d+)?\\s*MB"]

errors = []
CJK = re.compile(r"[\u4e00-\u9fff]")


def load(path):
    with open(path, encoding="utf-8") as fh:
        return json.load(fh)


def words(text):
    return len(re.findall(r"[A-Za-z0-9][A-Za-z0-9'\u2019\-]*", text))


def scan_forbid(rel):
    path = os.path.join(ROOT, rel)
    if not os.path.exists(path):
        return
    text = open(path, encoding="utf-8").read()
    for pat in FORBID:
        m = re.search(pat, text, re.I)
        if m:
            errors.append("禁词门禁：%s 出现「%s」（%s）" % (rel, m.group(0), pat))
    print("禁词检查 %s：OK" % rel)


def scan_forbid_dir():
    for base in (os.path.join("data", "source"), os.path.join("data", "local")):
        d = os.path.join(ROOT, base)
        if not os.path.isdir(d):
            continue
        for fn in sorted(os.listdir(d)):
            if fn.endswith((".json", ".md", ".txt")):
                scan_forbid(os.path.join(base, fn))


def check_vocab(vocab):
    for it in vocab:
        if not it.get("zh"):
            errors.append("词库缺中文释义：%s" % it.get("en"))
        if not it.get("id"):
            errors.append("词库缺 id：%s" % it.get("en"))
        if it.get("cat") not in CATS:
            errors.append("词库分类非法：%s %s" % (it.get("en"), it.get("cat")))
        if it.get("origin") != "原创":
            errors.append("词条 origin 不是「原创」：%s" % it.get("en"))
        if it.get("cat") == "theme" and it.get("topic") not in THEMES:
            errors.append("主题词 topic 非法：%s %s" % (it.get("en"), it.get("topic")))
    ids = [x["id"] for x in vocab]
    if len(ids) != len(set(ids)):
        errors.append("vocab.json 词条 id 有重复")
    by_en = {}
    for x in vocab:
        by_en.setdefault(x["en"].strip().lower(), []).append(x)
    bad_dup = []
    for k, arr in by_en.items():
        if len(arr) > 1:
            ok = len(arr) == 2 and all(x["cat"] == "core" for x in arr) and set(x.get("kind") for x in arr) == {"n", "v"}
            if not ok:
                bad_dup.append(k)
    if bad_dup:
        errors.append("vocab.json 同一拼写出现多条：%s" % sorted(bad_dup)[:8])
    cats = {}
    for x in vocab:
        cats[x["cat"]] = cats.get(x["cat"], 0) + 1
    print("词库源：%d 条（%s）" % (len(vocab), " ".join("%s=%d" % kv for kv in sorted(cats.items()))))
    return cats


def check_learning(learning, vocab):
    ids = [x["id"] for x in vocab]
    idset = set(ids)
    if not isinstance(learning, dict):
        errors.append("learning.json 不是以词条 id 为键的对象")
        return {}
    miss = [k for k in ids if k not in learning]
    extra = [k for k in learning if k not in idset]
    if miss:
        errors.append("learning.json 缺少 %d 个词条的学习解析：%s" % (len(miss), miss[:6]))
    if extra:
        errors.append("learning.json 出现词库外的 id：%s" % extra[:6])
    brk_types = {"pre", "root", "suf", "word"}
    stat = {"ipa": 0, "brk": 0, "near": 0, "syn": 0, "ex": 0, "ex_zh": 0}
    for k in ids:
        L = learning.get(k)
        if not isinstance(L, dict):
            # miss 已单独报过
            continue
        ipa = L.get("ipa")
        if not (isinstance(ipa, str) and len(ipa) > 2 and ipa.startswith("/") and ipa.endswith("/")):
            errors.append("词条 %s 音标格式不对：%r" % (k, ipa))
        else:
            stat["ipa"] += 1
            if "\u025b" in ipa:
                errors.append("词条 %s 音标用了 ɛ，应统一写作 e：%s" % (k, ipa))
            if "pl\u00e6nt" in ipa:
                errors.append("词条 %s 的 plant 应为英式 /plɑːnt/：%s" % (k, ipa))
        brk = L.get("brk")
        if brk is not None:
            if not isinstance(brk, list) or not brk:
                errors.append("词条 %s 的 brk 不是非空数组" % k)
            else:
                for part in brk:
                    if not (isinstance(part, list) and len(part) == 3 and part[0] in brk_types
                            and isinstance(part[1], str) and part[1].strip()
                            and isinstance(part[2], str) and part[2].strip()):
                        errors.append("词条 %s 的拆解部件不合法：%r" % (k, part))
                stat["brk"] += 1
        near = L.get("near")
        if near is not None:
            if not isinstance(near, list) or not near:
                errors.append("词条 %s 的 near 不是非空数组" % k)
            else:
                for n in near:
                    if not isinstance(n, dict) or n.get("id") not in idset or not n.get("en") or not n.get("tag"):
                        errors.append("词条 %s 的形近词项不合法：%r" % (k, n))
                stat["near"] += 1
        syn = L.get("syn")
        if syn is not None:
            if not isinstance(syn, list) or not syn:
                errors.append("词条 %s 的 syn 不是非空数组" % k)
            else:
                seen = set()
                for s in syn:
                    if not isinstance(s, dict) or s.get("id") not in idset or not s.get("en"):
                        errors.append("词条 %s 的近义词项不合法：%r" % (k, s))
                    elif s["id"] == k:
                        errors.append("词条 %s 的近义词不能是自身" % k)
                    elif s["id"] in seen:
                        errors.append("词条 %s 的近义词重复：%s" % (k, s["id"]))
                    else:
                        seen.add(s["id"])
                # 与 near（形近 / 易混）不得重复列同一词
                ndup = seen & set(n.get("id") for n in (near or []) if isinstance(n, dict))
                if ndup:
                    errors.append("词条 %s 的近义词与形近/易混词重复：%s" % (k, sorted(ndup)[:4]))
                stat["syn"] += 1
        ex = L.get("ex")
        if not isinstance(ex, list) or not ex:
            errors.append("词条 %s 没有例句" % k)
            continue
        if len(ex) > 3:
            errors.append("词条 %s 例句超过 3 条" % k)
        for e in ex:
            if not isinstance(e, dict) or not str(e.get("en", "")).strip() or not str(e.get("src", "")).strip():
                errors.append("词条 %s 的例句缺 en 或 src：%r" % (k, e))
            elif len(str(e["en"])) > 320:
                errors.append("词条 %s 例句过长（%d 字符）" % (k, len(str(e["en"]))))
            else:
                s = str(e["en"]).strip()
                if (CJK.search(s) or "\n" in s or "[" in s or "{" in s
                        or s[-1] not in ".?!" or words(s) < 4
                        or len(re.findall(r"\s/\s", s)) >= 2
                        or re.search(r"_{2,}|\u2026|\.\.\.", s)
                        or s[0].islower() or re.match(r"^['\"\u2018\u2019][a-z]", s)):
                    errors.append("词条 %s 例句不合格（疑似中文解析 / 残句 / 模板 / 罗列）：%s" % (k, s[:60]))
        stat["ex"] += len(ex)
        stat["ex_zh"] += sum(1 for e in ex if isinstance(e, dict) and e.get("zh"))
    print("学习解析：音标 %d · 构词/逐词拆解 %d · 形近易混 %d · 近义词 %d · 例句 %d 条（含中文译文 %d 条）" % (
        stat["ipa"], stat["brk"], stat["near"], stat["syn"], stat["ex"], stat["ex_zh"]))
    return stat


def flat_text(x):
    if isinstance(x, str):
        return x
    if isinstance(x, list):
        return " ".join(flat_text(i) for i in x)
    return " "


def check_reading(reading):
    sets = reading.get("sets", [])
    if not sets:
        errors.append("阅读没有模拟套")
    grand = 0
    mcq_refs = [0]
    mcq_total = [0]
    for st in sets:
        parts = st.get("parts", [])
        sid = st.get("id")
        if len(parts) != 5:
            errors.append("阅读 %s 应有 5 个 Part，实际 %d" % (sid, len(parts)))
        total = 0
        lens = {}
        for p in parts:
            label = "%s/%s" % (sid, p.get("key"))
            t = p.get("type")
            if not p.get("instr"):
                errors.append("阅读 %s 缺说明" % label)
            if t == "match":
                n = sum(words(flat_text(x.get("body"))) for x in p.get("texts", []))
                lens["P1"] = n
                if not (250 <= n <= 350):
                    errors.append("阅读 %s 四段合计 %d 词，超出真考篇幅 250–350" % (label, n))
                for x in p.get("texts", []):
                    m = words(flat_text(x.get("body")))
                    if not (60 <= m <= 85):
                        errors.append("阅读 %s %s 段 %d 词，超出每段 60–85" % (label, x.get("id"), m))
            elif t == "gaps":
                n = words(flat_text(p.get("paragraphs", [])))
                lens["P2"] = n
                if not (450 <= n <= 550):
                    errors.append("阅读 %s 短文 %d 词，超出真考篇幅 450–550" % (label, n))
            elif t == "mcq":
                n = words(flat_text(p.get("body", [])))
                lens["P3"] = n
                if not (450 <= n <= 550):
                    errors.append("阅读 %s 短文 %d 词，超出真考篇幅 450–550" % (label, n))
                refs = sum(1 for it in p.get("items", []) if re.search(
                    r"(first|second|third|fourth|fifth|last|final)\s+paragraph|paragraph\s+\d",
                    it.get("q", ""), re.I))
                mcq_refs[0] += refs
                mcq_total[0] += len(p.get("items", []))
                if refs > 2:
                    errors.append("阅读 %s Part 3 有 %d 题题干点名段落（应 ≤ 2）" % (label, refs))
            elif t == "cloze":
                n = words(flat_text(p.get("body", [])))
                if not (280 <= n <= 330):
                    errors.append("阅读 %s 完形正文 %d 词，超出 280–330" % (label, n))
            if t == "gaps":
                oids = [o[0] for o in p["options"]]
                if oids != list("ABCDEFG"):
                    errors.append("阅读 %s 选项应为 A–G 七个句子，实际 %s" % (label, oids))
                ids = set(oids)
                gaps = []
                for para in p["paragraphs"]:
                    for tok in para:
                        if isinstance(tok, dict) and "gap" in tok:
                            gaps.append(str(tok["gap"]))
                if sorted(gaps) != sorted(p["answers"].keys()):
                    errors.append("阅读 %s 空号与答案不匹配：%s vs %s" % (label, gaps, sorted(p["answers"].keys())))
                for g in gaps:
                    if p["answers"].get(g) not in ids:
                        errors.append("阅读 %s 空 (%s) 答案不在选项内" % (label, g))
                    if not p.get("explain", {}).get(g):
                        errors.append("阅读 %s 空 (%s) 缺解析" % (label, g))
                    elif re.search(r"[A-G] 的", p.get("explain", {}).get(g, "")):
                        errors.append("阅读 %s 空 (%s) 解析引用了选项字母（重排后会错位）" % (label, g))
                unused = [x for x in oids if x not in set(p["answers"].values())]
                if len(unused) != 2:
                    errors.append("阅读 %s 应有 2 个用不上的干扰句，实际 %d 个" % (label, len(unused)))
                if "A–G" not in p.get("instr", ""):
                    errors.append("阅读 %s 说明未写明 A–G 七个句子" % label)
                total += len(gaps)
            elif t == "match":
                tids = [x["id"] for x in p["texts"]]
                if tids != ["A", "B", "C", "D"]:
                    errors.append("阅读 %s 应为四段短文 A–D，实际 %s" % (label, tids))
                ids = set(tids)
                for it in p["items"]:
                    if it.get("ans") not in ids or not it.get("why"):
                        errors.append("阅读 %s 题 %s 答案或解析有误" % (label, it.get("n")))
                total += len(p["items"])
            elif t in ("mcq", "cloze", "correct"):
                for it in p["items"]:
                    if t == "correct":
                        if "ans" not in it or not it.get("why"):
                            errors.append("阅读 %s 题 %s 缺答案或解析" % (label, it.get("n")))
                        elif it["ans"]:
                            if not re.search(r"\b" + re.escape(it["ans"]) + r"\b", it["text"], re.I):
                                errors.append("阅读 %s 题 %s 的多余词不在句子里：%s" % (label, it.get("n"), it["ans"]))
                            if len(re.findall(r"\b" + re.escape(it["ans"]) + r"\b", it["text"], re.I)) != 1:
                                errors.append("阅读 %s 题 %s 的多余词在句中出现了多次：%s" % (label, it.get("n"), it["ans"]))
                            if re.search(r"应改为|应改成|改成|改为|不用", it.get("why", "")):
                                errors.append("阅读 %s 题 %s 的解析按改错写而非删词（应写去掉）" % (label, it.get("n")))
                    else:
                        if not (0 <= it.get("a", -1) < len(it.get("opts", []))) or not it.get("why"):
                            errors.append("阅读 %s 题 %s 答案或解析有误" % (label, it.get("n")))
                        if t in ("cloze", "mcq") and len(it.get("opts", [])) != 4:
                            errors.append("阅读 %s 题 %s 不是四个选项" % (label, it.get("n")))
                if t == "correct":
                    nc = sum(1 for it in p["items"] if not it.get("ans"))
                    if not (2 <= nc <= 4):
                        errors.append("阅读 %s 改错题 CORRECT 行应为 2–4 行，实际 %d" % (label, nc))
                total += len(p["items"])
            else:
                errors.append("阅读 %s 题型未知：%s" % (label, t))
        if total != 45:
            errors.append("阅读 %s 总题数应为 45，实际 %d" % (sid, total))
        grand += total
        print("阅读 %s：5 个 Part，%d 题；篇幅 P1 %d / P2 %d / P3 %d 词" % (
            sid, total, lens.get("P1", 0), lens.get("P2", 0), lens.get("P3", 0)))
    if mcq_total[0] and mcq_refs[0] / float(mcq_total[0]) > 0.20:
        errors.append("阅读 Part 3 题干点名段落占比 %.0f%%（应 ≤ 20%%）" % (mcq_refs[0] * 100.0 / mcq_total[0]))
    print("阅读：%d 套，共 %d 题；Part 3 题干点名段落 %d / %d" % (len(sets), grand, mcq_refs[0], mcq_total[0]))
    check_reading_guides(reading)


def check_reading_guides(reading):
    """逐句精读门禁：每个 Part 的每一句都要有译文与考点，每道题都要有定位 / 考点 / 排除三项详解。"""
    sets = reading.get("sets", [])
    tot_s = tot_q = 0
    letter_ref = re.compile(r"(?:选|选项|答案)\s*[A-D]\b|\b[A-D]\s*(?:项|选项)")
    for st in sets:
        sid = st.get("id")
        for p in st.get("parts", []):
            label = "%s/%s" % (sid, p.get("key"))
            g = p.get("guide")
            if not isinstance(g, dict) or not isinstance(g.get("sents"), list) or not isinstance(g.get("q"), dict):
                errors.append("阅读 %s 缺逐句精读数据" % label)
                continue
            units = reading_units(p)
            sents = g["sents"]
            if len(sents) != len(units):
                errors.append("阅读 %s 精读句数 %d 与正文切分句数 %d 不一致" % (label, len(sents), len(units)))
            else:
                for i, (rec, u) in enumerate(zip(sents, units)):
                    if rec.get("en") != u["en"]:
                        errors.append("阅读 %s 精读第 %d 句与正文不一致" % (label, i + 1))
                    if rec.get("seg") != u.get("seg") or rec.get("p") != u.get("p"):
                        errors.append("阅读 %s 精读第 %d 句段号与切分不一致" % (label, i + 1))
                    zh = str(rec.get("zh", "")).strip()
                    pt = str(rec.get("pt", "")).strip()
                    if not zh or not CJK.search(zh) or len(zh) < 4:
                        errors.append("阅读 %s 精读第 %d 句缺中文译文" % (label, i + 1))
                    if not pt or not CJK.search(pt) or len(pt) < 15:
                        errors.append("阅读 %s 精读第 %d 句考点说明过短" % (label, i + 1))
                    tot_s += 1
            if p.get("type") == "gaps":
                want = sorted(p.get("answers", {}).keys(), key=lambda x: int(x))
            else:
                want = [str(it.get("n")) for it in p.get("items", [])]
            q = g["q"]
            extra = [k for k in q if k not in want]
            if extra:
                errors.append("阅读 %s 精读题号多出：%s" % (label, sorted(extra, key=lambda x: int(x))))
            for n in want:
                v = q.get(n)
                if not isinstance(v, dict):
                    errors.append("阅读 %s 第 %s 题缺精读详解" % (label, n))
                    continue
                for f in ("loc", "pt", "trap"):
                    t = str(v.get(f, "")).strip()
                    if not t:
                        errors.append("阅读 %s 第 %s 题详解缺 %s" % (label, n, f))
                    elif f != "loc" and (not CJK.search(t) or len(t) < 8):
                        errors.append("阅读 %s 第 %s 题详解 %s 过短" % (label, n, f))
                    if p.get("type") != "match" and letter_ref.search(t):
                        errors.append("阅读 %s 第 %s 题详解 %s 引用了选项字母" % (label, n, f))
                tot_q += 1
    print("逐句精读：%d 套共 %d 句、%d 题详解（定位 / 考点 / 排除）" % (len(sets), tot_s, tot_q))
    if tot_s < 900 or tot_q < 450:
        errors.append("逐句精读覆盖不足：%d 句 / %d 题（应为 10 套全量）" % (tot_s, tot_q))


def check_reading_layout(rd):
    """构建后门禁：答案分布 / 序列去重 / 选项长度偏差 / 完形答案重复 / 改错答案词频。"""
    sets = rd.get("sets", [])
    for t in ("cloze", "mcq"):
        seqs = {}
        counts = [0, 0, 0, 0]
        for st in sets:
            hit = [p for p in st["parts"] if p.get("type") == t]
            if not hit:
                continue
            part = hit[0]
            seq = "".join("ABCD"[it["a"]] for it in part["items"])
            if seq in seqs:
                errors.append("阅读 %s/%s 答案序列与 %s 相同：%s" % (st["id"], t, seqs[seq], seq))
            seqs[seq] = "%s/%s" % (st["id"], t)
            n = len(seq)
            for ch in seq:
                counts["ABCD".index(ch)] += 1
            for k in range(4):
                share = seq.count("ABCD"[k]) / float(n)
                if not (0.15 <= share <= 0.40):
                    errors.append("阅读 %s/%s 选项 %s 占比 %.0f%% 超出 15–40%%" % (st["id"], t, "ABCD"[k], share * 100))
        tot = float(sum(counts)) or 1.0
        shares = [int(round(c * 100.0 / tot)) for c in counts]
        for k in range(4):
            if not (0.20 <= counts[k] / tot <= 0.30):
                errors.append("阅读 %s 总体选项 %s 占比 %.1f%% 超出 20–30%%" % (t, "ABCD"[k], counts[k] * 100.0 / tot))
        print("阅读 %s 答案分布：A/B/C/D = %s%%；%d 套序列互异：%s" % (
            t, "/".join(str(x) for x in shares), len(seqs), "OK" if len(seqs) == len(sets) else "DUP"))

    # Part 2：A–G 每个字母都要能当答案，且各套未用字母不要总落在同样两个上
    gap_letters, unused_pairs = [], set()
    for st in sets:
        part = [p for p in st["parts"] if p.get("type") == "gaps"][0]
        ans = [part["answers"][str(k)] for k in range(1, 6)]
        gap_letters.extend(ans)
        unused = "".join(x for x in "ABCDEFG" if x not in ans)
        if len(unused) != 2:
            errors.append("阅读 %s/Part 2 未用选项应为 2 个，实际 %s" % (st["id"], unused))
        unused_pairs.add(unused)
    dist = dict((x, gap_letters.count(x)) for x in "ABCDEFG")
    for x in "ABCDEFG":
        if not (5 <= dist[x] <= 9):
            errors.append("阅读 Part 2 答案字母 %s 出现 %d 次，应落在 5–9 次" % (x, dist[x]))
    if len(unused_pairs) < 4:
        errors.append("阅读 Part 2 各套未用字母组合仅 %d 种（应 ≥ 4 种）" % len(unused_pairs))
    print("阅读 Part 2 答案字母分布：%s；未用字母组合 %d 种" % (
        " ".join("%s%d" % (k, dist[k]) for k in "ABCDEFG"), len(unused_pairs)))

    # Part 3：正确项不能总是唯一最长 / 唯一最短（防「选最长」或「选最短」猜题）
    total_long, total_short, total_q = 0, 0, 0
    for st in sets:
        part = [p for p in st["parts"] if p.get("type") == "mcq"][0]
        nlong = 0; nshort = 0
        for it in part["items"]:
            Ls = [words(o) for o in it["opts"]]
            if Ls[it["a"]] == max(Ls) and Ls.count(max(Ls)) == 1:
                nlong += 1; total_long += 1
            if Ls[it["a"]] == min(Ls) and Ls.count(min(Ls)) == 1:
                nshort += 1; total_short += 1
            total_q += 1
        if nlong > 3:
            errors.append("阅读 %s/Part 3 正确项唯一最长 %d 题（应 ≤ 3）" % (st["id"], nlong))
        if nshort > 3:
            errors.append("阅读 %s/Part 3 正确项唯一最短 %d 题（应 ≤ 3）" % (st["id"], nshort))
    if total_q and total_long / float(total_q) > 0.35:
        errors.append("阅读 Part 3 正确项唯一最长 %d/%d 题（应 ≤ 35%%）" % (total_long, total_q))
    if total_q and total_short / float(total_q) > 0.35:
        errors.append("阅读 Part 3 正确项唯一最短 %d/%d 题（应 ≤ 35%%）" % (total_short, total_q))
    print("阅读 Part 3 正确项唯一最长 %d / 唯一最短 %d / 共 %d 题" % (total_long, total_short, total_q))

    # Part 4：同一套完形答案词不得重复
    for st in sets:
        part = [p for p in st["parts"] if p.get("type") == "cloze"][0]
        words_ans = [it["opts"][it["a"]].lower() for it in part["items"]]
        dups = sorted(set(x for x in words_ans if words_ans.count(x) > 1))
        if dups:
            errors.append("阅读 %s/Part 4 同一套出现重复答案：%s" % (st["id"], ", ".join(dups)))

    # Part 5：答案词跨套不要过度集中（to / it 等不要占掉一大片）
    p5freq = {}
    for st in sets:
        part = [p for p in st["parts"] if p.get("type") == "correct"][0]
        for it in part["items"]:
            a = (it.get("ans") or "").strip().lower()
            if a:
                p5freq[a] = p5freq.get(a, 0) + 1
    if p5freq:
        top = max(p5freq.values())
        if top > 10:
            errors.append("阅读 Part 5 同一多余词最多出现 %d 次（应 ≤ 10）" % top)
        print("阅读 Part 5 多余词最高频：%s × %d" % (
            max(p5freq, key=p5freq.get), top))


def check_route(route):
    lessons = route.get("lessons", [])
    if len(lessons) != 18:
        errors.append("学习路线应为 18 课，实际 %d" % len(lessons))
    for l in lessons:
        if l.get("theme") not in THEMES:
            errors.append("路线 %s 关联主题非法：%s" % (l.get("key"), l.get("theme")))
        if not l.get("summary") or not l.get("focus"):
            errors.append("路线 %s 缺导读或考点" % l.get("key"))
        if len(l.get("exprs", [])) != 6 or len(l.get("examples", [])) != 2 or len(l.get("quiz", [])) != 3:
            errors.append("路线 %s 内容条数不符（应 6 表达 / 2 例句 / 3 小练）" % l.get("key"))
        for q in l.get("quiz", []):
            if not (0 <= q.get("a", -1) < len(q.get("opts", []))) or not q.get("why"):
                errors.append("路线 %s 小练答案或解析有误" % l.get("key"))
    print("学习路线：%d 课，小练 %d 题" % (len(lessons), sum(len(l.get("quiz", [])) for l in lessons)))


def check_listening(listening):
    sets = listening.get("sets", [])
    if not sets:
        errors.append("听力没有模拟套")
    for st in sets:
        total = 0
        for p in st.get("parts", []):
            t = p.get("type")
            if t == "fill":
                for rec in p.get("recordings", []):
                    if not rec.get("lines"):
                        errors.append("听力 %s 录音缺文本" % rec.get("title"))
                    for it in rec.get("items", []):
                        total += 1
                        if not it.get("ans") or not it.get("why"):
                            errors.append("听力 %s 填空 %s 缺答案或解析" % (st.get("id"), it.get("n")))
            elif t == "match":
                ids = [s["id"] for s in p["speakers"]]
                if len(ids) != 5 or len(set(ids)) != 5:
                    errors.append("听力 %s 匹配应有 5 位说话人，实际 %s" % (st.get("id"), ids))
                for sp in p["speakers"]:
                    if not sp.get("lines"):
                        errors.append("听力 %s 说话人 %s 缺文本" % (st.get("id"), sp.get("id")))
                tasks = p.get("tasks", [])
                if len(tasks) != 2:
                    errors.append("听力 %s 匹配应有 Task One / Task Two 两项任务，实际 %d" % (st.get("id"), len(tasks)))
                for tk in tasks:
                    if [o[0] for o in tk.get("options", [])] != list("ABCDEFGH"):
                        errors.append("听力 %s %s 选项不是 A–H 八个" % (st.get("id"), tk.get("label")))
                    ans = tk.get("answers", {})
                    whys = tk.get("whys", {})
                    vals = [ans.get(k) for k in ids]
                    if sorted(ans.keys()) != sorted(ids):
                        errors.append("听力 %s %s 答案键不是全部说话人" % (st.get("id"), tk.get("label")))
                    if len(set(vals)) != len(vals) or any(x not in "ABCDEFGH" or len(str(x)) != 1 for x in vals):
                        errors.append("听力 %s %s 答案有重复或超出 A–H：%s" % (st.get("id"), tk.get("label"), vals))
                    for k in ids:
                        total += 1
                        if not ans.get(k) or not whys.get(k):
                            errors.append("听力 %s 匹配 %s 说话人 %s 缺答案或解析" % (st.get("id"), tk.get("label"), k))
            elif t == "mcq":
                if not p.get("lines"):
                    errors.append("听力 %s 长对话缺文本" % st.get("id"))
                for it in p.get("items", []):
                    total += 1
                    if not (0 <= it.get("a", -1) < len(it.get("opts", []))) or not it.get("why"):
                        errors.append("听力 %s 选择 %s 答案或解析有误" % (st.get("id"), it.get("n")))
            else:
                errors.append("听力 %s 题型未知：%s" % (st.get("id"), t))
        if total != 30:
            errors.append("听力 %s 应为 30 题，实际 %d" % (st.get("id"), total))
        print("听力 %s：3 部分 %d 题" % (st.get("id"), total))


def _l_words(s):
    return len(re.findall(r"[A-Za-z0-9']+", s))


def _l_set_text(st):
    out = []
    for p in st["parts"]:
        if p["type"] == "fill":
            for r in p["recordings"]:
                out += [t for _, t in r["lines"]]
        elif p["type"] == "match":
            for s in p["speakers"]:
                out += s["lines"]
        else:
            out += [t for _, t in p["lines"]]
    return " ".join(out)


def _r_set_text(st):
    def flat(x):
        if isinstance(x, str):
            return x
        if isinstance(x, list):
            return " ".join(flat(v) for v in x)
        return ""
    out = []
    for p in st["parts"]:
        t = p["type"]
        if t == "match":
            out += [x["body"] for x in p["texts"]] + [it["text"] for it in p["items"]]
        elif t == "gaps":
            out.append(flat(p["paragraphs"]))
            out += [o[1] for o in p["options"]]
        elif t in ("mcq", "cloze"):
            out.append(flat(p["body"]))
            for it in p["items"]:
                if "q" in it:
                    out.append(it["q"])
                if "opts" in it:
                    out += it["opts"]
        elif t == "correct":
            out += [it["text"] for it in p["items"]]
    return " ".join(out)


def _glossary_ok(w, text):
    low = text.lower()
    parts = [x for x in re.split(r"[\s]+", w.lower()) if x]
    for tok in parts:
        stem = tok[:max(4, len(tok) - 2)]
        if stem not in low:
            return False
    return True


def check_listening_quality(listening):
    """听力命题质量门禁：篇幅、P1 答案词数/数字读法、P2 字母均衡、P3 正确项长度偏差。"""
    letters = "ABCDEFGH"
    allc = collections.Counter()
    t1 = collections.Counter()
    t2 = collections.Counter()
    longest_total = 0
    for st in listening.get("sets", []):
        parts = {p["key"]: p for p in st["parts"]}
        p1, p2, p3 = parts["p1"], parts["p2"], parts["p3"]
        w1 = sum(_l_words(t) for r in p1["recordings"] for _, t in r["lines"])
        w2 = sum(_l_words(t) for s in p2["speakers"] for t in s["lines"])
        w3 = sum(_l_words(t) for _, t in p3["lines"])
        tot = w1 + w2 + w3
        if not (350 <= w1 <= 480):
            errors.append("听力 %s Part 1 共 %d 词，超出 350–480" % (st["id"], w1))
        if not (280 <= w2 <= 390):
            errors.append("听力 %s Part 2 共 %d 词，超出 280–390" % (st["id"], w2))
        if not (460 <= w3 <= 620):
            errors.append("听力 %s Part 3 共 %d 词，超出 460–620" % (st["id"], w3))
        if not (1150 <= tot <= 1450):
            errors.append("听力 %s 全套管 %d 词，超出 1150–1450" % (st["id"], tot))
        # Part 1
        cans = []
        for r in p1["recordings"]:
            joined = " ".join(t for _, t in r["lines"])
            if re.search(r"\b\d{5,}\b|\b\d+-\d+\b|\b0\d+\b", joined):
                errors.append("听力 %s 录音含数字串（会读成基数词或减号）：%s" % (st["id"], r["title"]))
            for it in r["items"]:
                a = it["ans"][0]
                cans.append(a.lower())
                if len(a.split()) > 2:
                    errors.append("听力 %s 第 %s 题规范答案超过两个词：%s" % (st["id"], it["n"], a))
                if re.search(r"\d{3,}|\d+-\d+|\d+ \d+|^0\d", a) and a in joined:
                    errors.append("听力 %s 第 %s 题数字答案仍以阿拉伯数字写在录音文本里：%s" % (st["id"], it["n"], a))
        dup = [k for k, v in collections.Counter(cans).items() if v > 1]
        if dup:
            errors.append("听力 %s Part 1 同套答案重复：%s" % (st["id"], dup))
        # Part 2
        for ti, tk in enumerate(p2["tasks"]):
            for spk in [s["id"] for s in p2["speakers"]]:
                a = tk["answers"].get(spk)
                allc[a] += 1
                (t1 if ti == 0 else t2)[a] += 1
        # Part 3
        nl = 0
        for it in p3["items"]:
            if len(it["opts"]) != 3:
                errors.append("听力 %s 选择 %s 不是三选一" % (st["id"], it["n"]))
            L = [len(o.split()) for o in it["opts"]]
            if L[it["a"]] == max(L) and L.count(max(L)) == 1:
                nl += 1
                longest_total += 1
        if nl > 4:
            errors.append("听力 %s Part 3 正确项唯一最长 %d 题（应 ≤ 4）" % (st["id"], nl))
    for ch in letters:
        if not (8 <= allc[ch] <= 17):
            errors.append("听力 Part 2 答案 %s 共 %d 次（应 8–17）" % (ch, allc[ch]))
        if t1[ch] < 3 or t2[ch] < 3:
            errors.append("听力 Part 2 答案 %s 分任务过少：Task One %d / Task Two %d" % (ch, t1[ch], t2[ch]))
    if longest_total > 28:
        errors.append("听力 Part 3 正确项唯一最长 %d / 80 题（应 ≤ 35%%）" % longest_total)
    print("听力 Part 2 答案分布：%s；Part 3 正确项唯一最长 %d / 80" % (
        "/".join("%s%d" % (c, allc[c]) for c in letters), longest_total))


def check_glossaries(reading, listening, vocab):
    vw = set(str(v.get("en", "")).lower().strip() for v in vocab)
    for label, sets, textfn in (("阅读", reading.get("sets", []), _r_set_text),
                                ("听力", listening.get("sets", []), _l_set_text)):
        total = 0
        for st in sets:
            gl = st.get("glossary")
            if not isinstance(gl, list) or len(gl) < 4:
                errors.append("%s %s 进阶词表不足 4 条" % (label, st.get("id")))
                continue
            txt = textfn(st)
            for g in gl:
                w = str(g.get("w", "")).strip()
                zh = str(g.get("zh", "")).strip()
                if not w or len(zh) < 2 or not re.search(r"[\u4e00-\u9fff]", zh):
                    errors.append("%s %s 进阶词条缺词或释义：%s" % (label, st.get("id"), g))
                    continue
                if w.lower() in vw:
                    errors.append("%s %s 进阶词 %s 已在词库内（不算超纲）" % (label, st.get("id"), w))
                if not _glossary_ok(w, txt):
                    errors.append("%s %s 进阶词 %s 未在正文出现" % (label, st.get("id"), w))
                total += 1
        print("%s进阶词：%d 条（均不在词库且正文出现）" % (label, total))


def main():
    vocab = load(os.path.join(SRC, "vocab.json"))
    cats = check_vocab(vocab)
    learning = load(os.path.join(SRC, "learning.json"))
    check_learning(learning, vocab)

    writing = load(os.path.join(SRC, "writing.json"))
    for m in writing["models"]:
        n = words(m["answer"])
        lo, hi = (40, 50) if m["part"] == 1 else (120, 140)
        if not (lo <= n <= hi):
            errors.append("范文 %s 词数 %d 不在 %d–%d" % (m.get("id", "?"), n, lo, hi))
        print("范文 part%d %-8s %3d 词 %s" % (m["part"], m.get("kind", ""), n, "OK" if lo <= n <= hi else "OUT"))

    reading = load(os.path.join(SRC, "reading.json"))
    check_reading(reading)
    route = load(os.path.join(SRC, "route.json"))
    check_route(route)
    listening = load(os.path.join(SRC, "listening.json"))
    check_listening(listening)
    check_listening_quality(listening)
    check_glossaries(reading, listening, vocab)

    speaking = load(os.path.join(SRC, "speaking.json"))
    if not speaking.get("part2"):
        errors.append("口语 Part 2 话题为空")
    for i, t in enumerate(speaking.get("part2", [])):
        hint = t[2] if len(t) > 2 and isinstance(t[2], list) else []
        if len(hint) != 3 or any((not isinstance(h, str)) or not h.strip() for h in hint):
            errors.append("口语 Part 2 第 %d 题缺少 3 条思路点拨" % (i + 1))
    for i, p in enumerate(speaking.get("part3", [])):
        demo = p.get("demo") or []
        moves = p.get("moves") or []
        if len(demo) != 10 or any((not isinstance(l, list)) or len(l) != 2 or l[0] not in ("A", "B") or not str(l[1]).strip() for l in demo):
            errors.append("口语 Part 3 第 %d 个情景的示范对话不是 10 轮 A/B 对白" % (i + 1))
        if len(p.get("decide") or []) != 2:
            errors.append("口语 Part 3 第 %d 个情景不是 2 个待决定问题" % (i + 1))
        if len(moves) != 3 or any((not isinstance(m, str)) or not m.strip() for m in moves):
            errors.append("口语 Part 3 第 %d 个情景缺少 3 条互动动作" % (i + 1))
    for i, r in enumerate(speaking.get("rubric", [])):
        if len(r) < 3 or not str(r[2]).strip():
            errors.append("口语评分维度 %d 缺少下一步练习提示" % (i + 1))
    print("口语：Part 1 %d 组，Part 2 %d 题，Part 3 %d 任务（示范对话 %d 轮），评分维度 %d 项" % (
        len(speaking.get("part1", [])), len(speaking.get("part2", [])), len(speaking.get("part3", [])),
        sum(len(p.get("demo") or []) for p in speaking.get("part3", [])), len(speaking.get("rubric", []))))

    if not os.path.exists(BUNDLE):
        errors.append("缺少 assets/data.js，请运行 python scripts/build_data.py")
    else:
        raw = open(BUNDLE, encoding="utf-8").read()
        if not raw.startswith("window.BEC_DATA = "):
            errors.append("assets/data.js 不是 build_data.py 生成的格式")
        else:
            try:
                data = json.loads(raw[len("window.BEC_DATA = "):].rstrip().rstrip(";"))
            except ValueError as e:
                errors.append("assets/data.js 解析失败：%s" % e)
                data = None
            if data:
                v = data["vocab"]
                if len(v) != len(vocab):
                    errors.append("data.js 词条数 %d 与源 %d 不一致，请重跑 build_data.py" % (len(v), len(vocab)))
                if [x["id"] for x in v] != [x["id"] for x in vocab]:
                    errors.append("data.js 词条顺序 / id 与源不一致，请重跑 build_data.py")
                if any(x["cat"] in ("official", "zhenti") for x in v):
                    errors.append("data.js 仍含旧分类 official / zhenti")
                g = data.get("groups", {})
                if g.get("dept", {}).get("count") != cats.get("dept", 0) + cats.get("job", 0):
                    errors.append("groups.dept.count 与数据不符")
                for key in ("phrase", "topic", "exam", "theme"):
                    if g.get(key, {}).get("count") != cats.get(key, 0):
                        errors.append("groups.%s.count 与实际不符" % key)
                if g.get("core_n", {}).get("count") != sum(1 for x in v if x["cat"] == "core" and x.get("kind") == "n") or \
                   g.get("core_v", {}).get("count") != sum(1 for x in v if x["cat"] == "core" and x.get("kind") == "v"):
                    errors.append("groups.core_n/core_v.count 与数据不符")
                if len(data.get("vocabThemes", [])) != 14 or sum(t["count"] for t in data["vocabThemes"]) != cats.get("theme", 0):
                    errors.append("vocabThemes 不是 14 个主题或计数不符")
                if len(data["route"]["lessons"]) != len(route["lessons"]):
                    errors.append("data.js 路线课数与源不一致")
                if len(data["reading"].get("sets", [])) != len(reading["sets"]):
                    errors.append("data.js 阅读套数与源不一致")
                check_reading_layout(data["reading"])
                gs_data = sum(len(p.get("guide", {}).get("sents", [])) for st in data["reading"]["sets"] for p in st["parts"])
                gq_data = sum(len(p.get("guide", {}).get("q", {})) for st in data["reading"]["sets"] for p in st["parts"])
                gs_src = sum(len(p.get("guide", {}).get("sents", [])) for st in reading["sets"] for p in st["parts"])
                gq_src = sum(len(p.get("guide", {}).get("q", {})) for st in reading["sets"] for p in st["parts"])
                if (gs_data, gq_data) != (gs_src, gq_src):
                    errors.append("data.js 阅读精读数量 %d 句 / %d 题与源 %d 句 / %d 题不一致，请重跑 build_data.py" % (
                        gs_data, gq_data, gs_src, gq_src))
                if len(data["listening"]["sets"]) != len(listening["sets"]):
                    errors.append("data.js 听力套数与源不一致")
                if "learning" in data:
                    errors.append("data.js 仍内嵌 learning（应拆到 assets/learning.js 按需加载），请重跑 build_data.py")
                lm = data.get("learningMeta") or {}
                if lm.get("count") != len(learning) or lm.get("ipa") != len(learning):
                    errors.append("data.js 的 learningMeta 统计与 learning.json 不一致，请重跑 build_data.py")
                syn_all = sum(1 for x in learning.values() if isinstance(x, dict) and x.get("syn"))
                near_all = sum(1 for x in learning.values() if isinstance(x, dict) and x.get("near"))
                if lm.get("syn") != syn_all or lm.get("near") != near_all:
                    errors.append("data.js 的 learningMeta.syn/near 与 learning.json 不一致（应为 %s/%s），请重跑 build_data.py" % (syn_all, near_all))
                ex_all = sum(len(x.get("ex") or []) for x in learning.values() if isinstance(x, dict))
                if lm.get("ex") != ex_all:
                    errors.append("data.js 的 learningMeta.ex（%s）应为例句总条数 %d，请重跑 build_data.py" % (lm.get("ex"), ex_all))
                print("data.js 词库：%d 条；路线 %d 课；阅读 %d 套；听力 %d 套；分组：%s" % (
                    len(v), len(data["route"]["lessons"]), len(data["reading"].get("sets", [])), len(data["listening"]["sets"]),
                    " ".join("%s=%d" % (k, g[k]["count"]) for k in g)))
        print("data.js：%.1f KB" % (os.path.getsize(BUNDLE) / 1024.0))

    if not os.path.exists(LEARNING_BUNDLE):
        errors.append("缺少 assets/learning.js，请运行 python scripts/build_data.py")
    else:
        lraw = open(LEARNING_BUNDLE, encoding="utf-8").read()
        if not lraw.startswith("window.BEC_LEARNING = "):
            errors.append("assets/learning.js 不是 build_data.py 生成的格式")
        else:
            try:
                ldata = json.loads(lraw[len("window.BEC_LEARNING = "):].rstrip().rstrip(";"))
            except ValueError as e:
                errors.append("assets/learning.js 解析失败：%s" % e)
                ldata = None
            if ldata is not None and ldata != learning:
                errors.append("assets/learning.js 与 learning.json 不一致，请重跑 build_data.py")
        print("learning.js：%.1f KB（按需加载）" % (os.path.getsize(LEARNING_BUNDLE) / 1024.0))

    scan_forbid_dir()
    scan_forbid("assets/app.js")
    scan_forbid("assets/learning.js")
    scan_forbid("index.html")
    scan_forbid("manifest.webmanifest")
    scan_forbid("sw.js")
    scan_forbid("README.md")
    scan_forbid("NOTICE.md")
    for gone in ("data/local", "scripts/extract_local.py"):
        if os.path.exists(os.path.join(ROOT, gone)):
            errors.append("仍存在本地依赖文件：%s" % gone)

    if errors:
        print("\nFAILED:")
        for e in errors:
            print(" -", e)
        return 1
    print("\nALL CHECKS PASSED")
    return 0


if __name__ == "__main__":
    sys.exit(main())
