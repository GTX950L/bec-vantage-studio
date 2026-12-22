# -*- coding: utf-8 -*-
"""
从 B 盘 BEC 本地资料中抽取「可公开的文本数据」：
  - 词表（xlsx / xls）→ data/local/vocab.json
  - 视频课目录、听力 track 目录 → data/local/media.json

用法：
  python scripts/extract_local.py [本地 BEC 根目录]
  默认根目录：B:/BEC/BEC学习

说明：本脚本只读取，不修改任何 B 盘文件；媒体文件（mp4/mp3/pdf）不入库。
"""
import glob
import json
import os
import re
import sys

ROOT = sys.argv[1] if len(sys.argv) > 1 else "B:/BEC/BEC学习"
OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "local")

# 修正原表里的明显拼写错误（只做确定性映射，不猜词）
TYPO = {
    "annual reort": "annual report",
    "busines trip": "business trip",
    "attach improtance to team building": "attach importance to team building",
    "open and hoest feedback": "open and honest feedback",
    "pratical and realistic workers": "practical and realistic workers",
    "management concultancy": "management consultancy",
    "device a structured way": "devise a structured way",
    "undertake regular staff appraislas": "undertake regular staff appraisals",
    "intergrate with existing member of staff": "integrate with existing members of staff",
    "the desclosure of confidential information": "the disclosure of confidential information",
    "idendify potential targets": "identify potential targets",
    "higher expectatioins": "higher expectations",
    "be benefical for": "be beneficial for",
    "thorogh market research": "thorough market research",
    "continous development": "continuous development",
    "focus recource on": "focus resources on",
    "Marketing and Sales Dircetors": "Marketing and Sales Directors",
    "dircetor general": "director general",
    "deliver result": "deliver results",
    "miss deadline": "miss deadlines",
    "buy up undervalued assets": "buy up undervalued assets",
    "top-level interpersonal and comunication skills": "top-level interpersonal and communication skills",
    "achieve the desir result": "achieve the desired result",
    "There is a great deal of goodwill among enployess.": "There is a great deal of goodwill among employees.",
    "Ideas and suggestions tabled at formail meetings are voiced.": "Ideas and suggestions tabled at formal meetings are voiced.",
    "well-establish area": "well-established area",
    "retention tate of": "retention rate of",
    "clear ecidence of": "clear evidence of",
    "wide dispers buyer and seller": "widely dispersed buyers and sellers",
    "well-establish area": "well-established area",
    "keep..sale stead": "keep sales steady",
    "on sb own term": "on one's own terms",
    "go without say": "go without saying",
    "blame for": "blame sb for",
    "be ...take on for": "take sth on for",
    "encoutage": "encourage",
    "get(worse)": "get worse",
    "point of lie": "point of sale",
    "in term of": "in terms of",
    "mean of communication": "means of communication",
    "as a mean of": "as a means of",
    "increase sb workforce": "increase one's workforce",
    "cover the increas cost": "cover the increased cost",
    "put forward sb idea": "put forward one's idea",
    "properly inform manager": "properly inform one's manager",
    "resource be allocated to": "resources are allocated to",
    "meet sb change need": "meet sb's changing needs",
    "clear ecidence of": "clear evidence of",
    "revolution the way most of us buy": "revolutionise the way most of us buy",
    "have sb say": "have a say",
    "buy decision": "buying decision",
    "one-year plan,therefore,must be drawn up": "a one-year plan must therefore be drawn up",
    "There are strong indication that…": "There are strong indications that…",
    "prefer choice": "preferred choice",
    "deal with subordinate": "deal with subordinates",
    "interpersonal skill": "interpersonal skills",
    "range of bank service": "range of bank services",
    "offer bank service to": "offer bank services to",
    "meet sb performance target": "meet one's performance targets",
    "at a sequence": "in sequence",
    "This can be seen as clear ecidence of…": "This can be seen as clear evidence of…",
}

CAT_RE = re.compile(r"^(Adj\+Noun|Noun\+Noun|Verb\+Noun|短语句型)", re.I)

# 原表释义勘误（已人工核对；重抽 vocab.json 时保持订正结果）
ZH_FIX = {
    "behind schedule": "落后于计划；进度落后",
    "devise a structured way": "设计一套有条理的方法",
    "compatible skill bases": "兼容的技能基础",
    "demand for sth is flat": "某方面的需求持平（不旺）",
}


def clean(s):
    if s is None:
        return ""
    s = str(s).replace("\u3000", " ").strip()
    s = re.sub(r"\s+", " ", s)
    return s


def fix(en):
    key = en.strip()
    return TYPO.get(key, en)


def slug(prefix, i):
    return "%s%03d" % (prefix, i)


# ---------------------------------------------------------------- xlsx
def read_xlsx(path):
    import openpyxl
    wb = openpyxl.load_workbook(path, data_only=True)
    out = {}
    for ws in wb.worksheets:
        rows = []
        for r in ws.iter_rows(values_only=True):
            vals = [clean(c) for c in r]
            if any(vals):
                rows.append(vals)
        out[ws.title] = rows
    return out


# ---------------------------------------------------------------- xls
def read_xls(path):
    import xlrd
    wb = xlrd.open_workbook(path)
    out = {}
    for sh in wb.sheets():
        rows = []
        for i in range(sh.nrows):
            vals = [clean(sh.cell_value(i, j)) for j in range(sh.ncols)]
            if any(vals):
                rows.append(vals)
        out[sh.name] = rows
    return out


def extract_vocab():
    items = []
    core_src = None
    phrases_src = None
    dept_src = None
    exam_src = None
    topic_files = []

    for f in glob.glob(ROOT + "/2.资料包/**/*.xlsx", recursive=True):
        b = os.path.basename(f)
        if "100核心词" in b:
            core_src = f
        elif "常用短语，常见" in b:
            dept_src = f
        elif "BEC常用短语" in b:
            exam_src = f
    for f in glob.glob(ROOT + "/2.资料包/**/*.xls", recursive=True):
        if "阅读词汇" in os.path.basename(f) or "词汇总结" in os.path.basename(f):
            topic_files.append(f)

    # 1) 100 核心名词 / 动词（原文只有英文，中文释义另由 data/source/vocab_core.json 提供）
    if core_src:
        wb = read_xlsx(core_src)
        for sheet, kind in ((u"商务英语100核心名词", "n"), (u"商务英语100核心动词", "v")):
            for row in wb.get(sheet, [])[1:]:
                for w in row:
                    w = clean(w)
                    if w and w.isascii():
                        items.append({"cat": "core", "kind": kind, "en": fix(w), "zh": "", "src": "100核心词"})

    # 2) 常用短语（带中文）
    if dept_src:
        wb = read_xlsx(dept_src)
        for row in wb.get(u"常用短语", []):
            en, zh = clean(row[0]), clean(row[1]) if len(row) > 1 else ""
            if en and zh:
                en = fix(en)
                items.append({"cat": "phrase", "en": en, "zh": ZH_FIX.get(en, zh), "src": "常用短语"})
        # 3) 部门与职位
        section = None
        for row in wb.get(u"常见公司部门和职位", []):
            en, zh = clean(row[0]), clean(row[1]) if len(row) > 1 else ""
            if en in ("Departments of a company", "Jobs"):
                section = "dept" if en == "Departments of a company" else "job"
                continue
            if en and zh and section:
                items.append({"cat": section, "en": fix(en), "zh": zh, "src": "部门职位"})

    # 4) BEC 常用短语（三列无中文，释义另由 data/source/vocab_exam_phrases.json 提供）
    if exam_src:
        wb = read_xlsx(exam_src)
        for sheet in ("一", "二", "三"):
            for row in wb.get(sheet, []):
                en = clean(row[0]) if row else ""
                if not en or en.startswith("说明："):
                    continue
                items.append({"cat": "exam", "en": fix(en), "zh": "", "src": "BEC常用短语" + sheet})

    # 5) 五个主题词汇表（xls）
    top = {"公司文化": "culture", "人力资源": "hr", "公司并购": "ma", "市场营销": "marketing", "年报": "finance"}
    for f in sorted(topic_files):
        b = os.path.basename(f)
        t = next((v for k, v in top.items() if k in b), "misc")
        wb = read_xls(f)
        for rows in wb.values():
            sub = ""
            for row in rows:
                cells = [c for c in row if c]
                if not cells:
                    continue
                if len(cells) == 1:
                    if CAT_RE.match(cells[0]):
                        sub = cells[0]
                    continue
                en, zh = cells[0], cells[1] if len(cells) > 1 else ""
                if not en or not zh:
                    continue
                items.append({"cat": "topic", "topic": t, "sub": sub, "en": fix(en), "zh": ZH_FIX.get(fix(en), zh), "src": "阅读词汇—" + t})

    # 去重（同 en + zh 保留第一条），生成稳定 id
    seen = set()
    out = []
    for it in items:
        key = (it["en"].lower(), it["zh"], it.get("kind", ""))
        if key in seen:
            continue
        seen.add(key)
        out.append(it)
    counters = {}
    for it in out:
        c = it["cat"]
        counters[c] = counters.get(c, 0) + 1
        it["id"] = "%s%03d" % (c[0], counters[c])
    return out


# ---------------------------------------------------------------- media
def extract_media():
    units = []
    vdir = os.path.join(ROOT, u"1.视频正课")
    for name in sorted(os.listdir(vdir)):
        d = os.path.join(vdir, name)
        if not os.path.isdir(d):
            continue
        files = sorted(f for f in os.listdir(d) if f.lower().endswith(".mp4"))
        size = sum(os.path.getsize(os.path.join(d, f)) for f in files)
        units.append({"dir": name, "files": files, "size_mb": round(size / 1048576.0, 1)})

    sets = []
    lroot = os.path.join(ROOT, u"2.资料包", u"BEC中级课程资料包", u"中级配套听力")
    for name in sorted(os.listdir(lroot)):
        d = os.path.join(lroot, name)
        if not os.path.isdir(d):
            continue
        files = []
        for root, dirs, names in os.walk(d):
            for n in names:
                if n.lower().endswith(".mp3"):
                    files.append(os.path.relpath(os.path.join(root, n), d).replace("\\", "/"))
        sets.append({"name": name, "count": len(files), "tracks": sorted(files)})
    return {"units": units, "listening_sets": sets}


def main():
    os.makedirs(OUT, exist_ok=True)
    if not os.path.exists(ROOT):
        print("本地资料根目录不存在：%s（跳过抽取，沿用已提交的 data/local）" % ROOT)
        return
    vocab = extract_vocab()
    media = extract_media()
    with open(os.path.join(OUT, "vocab.json"), "w", encoding="utf-8") as fh:
        json.dump(vocab, fh, ensure_ascii=False, indent=1)
    with open(os.path.join(OUT, "media.json"), "w", encoding="utf-8") as fh:
        json.dump(media, fh, ensure_ascii=False, indent=1)
    from collections import Counter
    print("vocab:", len(vocab), dict(Counter(x["cat"] for x in vocab)))
    print("video units:", len(media["units"]), "lessons:", sum(len(u["files"]) for u in media["units"]))
    print("listening sets:", len(media["listening_sets"]), "tracks:", sum(s["count"] for s in media["listening_sets"]))


if __name__ == "__main__":
    main()
