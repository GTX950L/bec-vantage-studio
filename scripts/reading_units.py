# -*- coding: utf-8 -*-
"""阅读逐句精读的「句段」切分规则。

build_data.py 与 check.py 共用，保证：
  * 每套每个 Part 的精读句段 = 原文按同一规则切出的句子（数量、文字完全一致）
  * Part 2 / Part 4 的句段按正确答案还原成完整句（学习时看到的是通顺全文）
"""
import re

_ABBR = ("mr", "mrs", "ms", "dr", "prof", "st", "no", "fig", "e.g", "i.e", "etc", "vs", "a.m", "p.m", "inc", "ltd", "co")
_SPLIT = re.compile("(?<=[.!?])[\"'\u2019\u201d)\\]]*\\s+")


def _is_abbr(text, end):
    """end 指向句末标点之后（空白之前）：看标点前的一个词是否常见缩写 / 人名首字母。"""
    m = re.search(r"(?:^|[\s(\"'‘“])([A-Za-z][A-Za-z.]*)\.$", text[:end])
    if not m:
        return False
    w = m.group(1)
    low = w.lower()
    if low in _ABBR:
        # "no" 只有在后接数字（No. 5）时才是缩写；句末的 "the answer is no." 要正常断句
        if low == "no":
            return bool(re.match(r"\s*\d", text[end:]))
        if low == "st":
            return bool(re.match(r"\s+[A-Z]", text[end:]))
        if low in ("a.m", "p.m"):
            # "at 9 a.m. on Friday" 不断句；"at 8 a.m. The crew..." 要断句
            return not bool(re.match(r"\s+[A-Z]", text[end:]))
        return True
    # 单个大写字母 + 点（人名首字母 J. Smith）才算缩写；1990s. 这类要正常断句
    return len(w) == 1 and w.isupper()


def split_sents(text):
    text = re.sub(r"\s+", " ", text).strip()
    if not text:
        return []
    out, start = [], 0
    for m in _SPLIT.finditer(text):
        end = m.start()
        if _is_abbr(text, end):
            continue
        seg = text[start:end + 1].strip()
        if seg:
            out.append(seg)
        start = m.end()
    tail = text[start:].strip()
    if tail:
        out.append(tail)
    return out


def _restore_gaps(para, part, kind):
    """把段落 token 还原成带答案的字符串。kind: 'gaps' | 'cloze'。"""
    opts = dict((o[0], o[1]) for o in part["options"]) if kind == "gaps" else None
    items = dict((it["n"], it) for it in part["items"]) if kind == "cloze" else None
    buf = []
    for tok in para:
        if isinstance(tok, str):
            buf.append(tok)
        else:
            g = tok["gap"]
            if kind == "gaps":
                buf.append(opts[part["answers"][str(g)]])
            else:
                it = items[g]
                buf.append(it["opts"][it["a"]])
    return "".join(buf)


def reading_units(part):
    """返回该 Part 的精读句段列表：[{'en': 句子, 'seg': 'A'|'p': 段号(1起)}]。"""
    t = part["type"]
    units = []
    if t == "match":
        for tx in part["texts"]:
            for s in split_sents(tx["body"]):
                units.append({"en": s, "seg": tx["id"]})
    elif t == "gaps":
        for i, para in enumerate(part["paragraphs"]):
            for s in split_sents(_restore_gaps(para, part, "gaps")):
                units.append({"en": s, "p": i + 1})
    elif t == "mcq":
        for i, para in enumerate(part["body"]):
            for s in split_sents(para):
                units.append({"en": s, "p": i + 1})
    elif t == "cloze":
        for i, para in enumerate(part["body"]):
            for s in split_sents(_restore_gaps(para, part, "cloze")):
                units.append({"en": s, "p": i + 1})
    elif t == "correct":
        for it in part["items"]:
            units.append({"en": it["text"].strip()})
    return units
