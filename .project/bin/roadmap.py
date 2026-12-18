"""Build the go-live tracker page from ROADMAP.md + TASKS.md + DECISIONS.md (D-012).

Usage: python .project/bin/roadmap.py [repo-root]
Writes .project/roadmap/index.html (template: .project/roadmap/page.html). Never edit the output by hand.
"""
import json
import re
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from pm import task_rows  # noqa: E402


def blocks(text):
    """'## Heading' -> list of lines under it."""
    out, cur = {}, None
    for line in text.splitlines():
        if line.startswith("## "):
            cur = out.setdefault(line[3:].strip(), [])
        elif cur is not None:
            cur.append(line)
    return out


def table(lines):
    rows = [[c.strip() for c in l.strip().strip("|").split("|")] for l in lines if l.strip().startswith("|")]
    rows = [r for r in rows if not all(re.fullmatch(r":?-+:?", c) for c in r)]
    return [dict(zip(rows[0], r)) for r in rows[1:]] if rows else []


def items(lines, prefix):
    return [re.sub(r"^(\d+\.|-)\s+", "", l).strip() for l in lines if re.match(prefix, l)]


def main(root):
    p = Path(root) / ".project"
    rm = blocks((p / "ROADMAP.md").read_text(encoding="utf-8"))
    tasks = {t["id"]: t for t in task_rows((p / "TASKS.md").read_text(encoding="utf-8"))}
    work = table(rm["Work items"])
    for w in work:
        t = tasks.get(w["Task"])
        if not t:
            sys.exit(f"ROADMAP.md names {w['Task']}, which is not in TASKS.md")
        w["Status"], w["Owner"] = t["status"], t["owner"]
    decisions = [{"id": m[0], "title": m[1], "date": m[2], "status": m[3]} for m in re.findall(
        r"^## (D-\d+) (.+?) - (\d{4}-\d{2}-\d{2}) - (\w+)", (p / "DECISIONS.md").read_text(encoding="utf-8"), re.M)]
    commit = subprocess.run(["git", "-C", str(root), "log", "-1", "--format=%h %cs"],
                            capture_output=True, text=True).stdout.strip()
    if subprocess.run(["git", "-C", str(root), "status", "--porcelain", ".project"],
                      capture_output=True, text=True).stdout.strip():
        commit += " + uncommitted .project edits"
    data = {
        "goal": items(rm["Goal"], r"- "), "status": items(rm["Status"], r"- "),
        "milestones": table(rm["Milestones"]), "work": work,
        "questions": table(rm["Owner decisions"]), "gates": items(rm["Test gates"], r"\d+\. "),
        "risks": table(rm["Risks"]), "later": items(rm["After launch"], r"- "),
        "decisions": decisions, "commit": commit,
    }
    page = (p / "roadmap" / "page.html").read_text(encoding="utf-8")
    blob = json.dumps(data, ensure_ascii=False).replace("</", "<\\/")
    out = p / "roadmap" / "index.html"
    out.write_text(page.replace("__DATA__", blob), encoding="utf-8")
    live = [w for w in work if w["M"] != "-"]
    done = sum(w["Status"] == "done" for w in live)
    print(f"{out}: {done}/{len(live)} work items done, {len(decisions)} decisions, built from {commit}")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else ".")
