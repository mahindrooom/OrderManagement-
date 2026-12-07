#!/usr/bin/env python3
"""Project memory helper. Stdlib only.

  pm.py init  <root>                 create .project/ from templates (never overwrites)
  pm.py brief <root> [T-###]         print the minimal context pack for a session
  pm.py claim <root> T-### <agent>   take ownership of a task (refuses if owned by another)
  pm.py check <root>                 enforce caps, ID hygiene, handoff presence

Exit codes: 0 ok, 1 problems found / refused, 2 usage error.
"""
import os
import re
import shutil
import sys
import time
from pathlib import Path

if hasattr(sys.stdout, "reconfigure"):  # Windows consoles/pipes default to cp1252
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

TEMPLATES = Path(__file__).resolve().parent.parent / "assets" / "templates"
CAPS = {"CONTEXT.md": 120, "DESIGN.md": 250}
HANDOFF_CAP = 40
TASK_ROW_CAP = 100
STATUSES = {"todo", "doing", "blocked", "review", "done"}
ID_RE = re.compile(r"\b(?:BR|FR|NFR|DS|D|T)-\d{3,}\b")
HEADING_RE = re.compile(r"^(#{2,3})\s+((?:BR|FR|NFR|DS|D)-\d{3,})\b")


def pdir(root):
    return Path(root) / ".project"


def read(p):
    return p.read_text(encoding="utf-8") if p.exists() else ""


def tokens(text):
    return len(text) // 4  # rough: ~4 chars per token


def sections(text):
    """Map ID -> markdown section text for '## ID' / '### ID' headings."""
    out, lines = {}, text.splitlines()
    for i, line in enumerate(lines):
        m = HEADING_RE.match(line)
        if not m:
            continue
        level, sid = len(m.group(1)), m.group(2)
        j = i + 1
        while j < len(lines) and not (
            lines[j].startswith("#") and len(lines[j]) - len(lines[j].lstrip("#")) <= level
        ):
            j += 1
        out.setdefault(sid, []).append("\n".join(lines[i:j]).rstrip())
    return out


def task_rows(text):
    rows = []
    for line in text.splitlines():
        cells = [c.strip() for c in line.strip().strip("|").split("|")]
        if len(cells) >= 5 and re.fullmatch(r"T-\d{3,}", cells[0]):
            rows.append({"id": cells[0], "title": cells[1], "reqs": cells[2],
                         "owner": cells[3], "status": cells[4], "line": line})
    return rows


def cmd_init(root):
    dst = pdir(root)
    created = []
    if not TEMPLATES.exists():
        print(f"Templates not found at {TEMPLATES}; run init from the skill's copy of pm.py.")
        return 1
    # vendor this script so every agent (any tool) can run it at a stable path
    vendored = dst / "bin" / "pm.py"
    if not vendored.exists():
        vendored.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(Path(__file__).resolve(), vendored)
        created.append(str(vendored.relative_to(root)))
    for src in TEMPLATES.rglob("*"):
        if src.is_file():
            target = dst / src.relative_to(TEMPLATES)
            if not target.exists():
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(src, target)
                created.append(str(target.relative_to(root)))
    print("Created:\n  " + "\n  ".join(created) if created else "Nothing to create; .project/ already complete.")
    print("Next: fill .project/CONTEXT.md with facts verified from the repo.")
    return 0


def cmd_brief(root, task_id=None):
    d = pdir(root)
    if not d.exists():
        print("No .project/ found. Run: pm.py init <root>")
        return 1
    out = ["=== CONTEXT ===", read(d / "CONTEXT.md").strip()]
    rows = task_rows(read(d / "TASKS.md"))
    if not task_id:
        open_rows = [r for r in rows if r["status"] != "done"]
        out += ["", "=== OPEN TASKS ==="] + [r["line"] for r in open_rows] or ["(none)"]
    else:
        row = next((r for r in rows if r["id"] == task_id), None)
        if not row:
            print(f"{task_id} not found in TASKS.md")
            return 1
        handoff = read(d / "handoffs" / f"{task_id}.md").strip()
        out += ["", "=== TASK ===", row["line"], "", "=== HANDOFF ===", handoff or "(no handoff yet - new task)"]
        ids = set(ID_RE.findall(row["line"] + "\n" + handoff))
        design = sections(read(d / "DESIGN.md"))
        # include design items that implement any requirement this task references
        for sid, secs in design.items():
            if any(r in s for s in secs for r in ids if r.startswith(("FR-", "NFR-"))):
                ids.add(sid)
        # pull IDs referenced by those design items (e.g. their decisions)
        for sid in [i for i in ids if i.startswith("DS-")]:
            ids |= set(ID_RE.findall("\n".join(design.get(sid, []))))
        sources = [("REQUIREMENTS", d / "specs" / "PRD.md", ("FR-", "NFR-")),
                   ("DESIGN", d / "DESIGN.md", ("DS-",)),
                   ("DECISIONS", d / "DECISIONS.md", ("D-",))]
        for label, path, prefixes in sources:
            secs = sections(read(path))
            hits = [s for i in sorted(ids) if i.startswith(prefixes) for s in secs.get(i, [])]
            if hits:
                out += ["", f"=== {label} (referenced only) ==="] + hits
    text = "\n".join(out)
    print(text)
    print(f"\n[brief ≈ {tokens(text)} tokens]")
    return 0


def cmd_claim(root, task_id, agent):
    d = pdir(root)
    lock = d / ".lock"
    for _ in range(50):
        try:
            fd = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
            break
        except FileExistsError:
            time.sleep(0.1)
    else:
        print(f"Could not acquire {lock} (stale? delete it if no agent is claiming).")
        return 1
    try:
        path = d / "TASKS.md"
        text = read(path)
        row = next((r for r in task_rows(text) if r["id"] == task_id), None)
        if not row:
            print(f"{task_id} not found in TASKS.md")
            return 1
        if row["owner"] not in ("", "-", agent):
            print(f"REFUSED: {task_id} is owned by {row['owner']} (status {row['status']}).")
            return 1
        new = f"| {row['id']} | {row['title']} | {row['reqs']} | {agent} | doing |"
        path.write_text(text.replace(row["line"], new, 1), encoding="utf-8")
        print(f"Claimed {task_id} for {agent}. Write handoffs/{task_id}.md before you stop.")
        return 0
    finally:
        os.close(fd)
        lock.unlink(missing_ok=True)


def cmd_check(root):
    d = pdir(root)
    if not d.exists():
        print("No .project/ found.")
        return 1
    issues = []
    for name, cap in CAPS.items():
        n = len(read(d / name).splitlines())
        if n > cap:
            issues.append(f"{name}: {n} lines > cap {cap} - summarize and cut")
    for h in sorted((d / "handoffs").glob("T-*.md")):
        n = len(read(h).splitlines())
        if n > HANDOFF_CAP:
            issues.append(f"handoffs/{h.name}: {n} lines > cap {HANDOFF_CAP}")

    rows = task_rows(read(d / "TASKS.md"))
    if len(rows) > TASK_ROW_CAP:
        issues.append(f"TASKS.md: {len(rows)} rows > {TASK_ROW_CAP} - archive done tasks")
    seen = set()
    for r in rows:
        if r["id"] in seen:
            issues.append(f"TASKS.md: duplicate {r['id']}")
        seen.add(r["id"])
        if r["status"] not in STATUSES:
            issues.append(f"TASKS.md: {r['id']} has invalid status '{r['status']}'")
        if r["status"] in ("doing", "blocked", "review") and not (d / "handoffs" / f"{r['id']}.md").exists():
            issues.append(f"{r['id']} is '{r['status']}' but handoffs/{r['id']}.md is missing")
        if r["status"] == "doing" and r["owner"] in ("", "-"):
            issues.append(f"{r['id']} is 'doing' with no owner")

    defined = {}
    for f in ["DECISIONS.md", "DESIGN.md", "specs/BRD.md", "specs/PRD.md"]:
        for sid, secs in sections(read(d / f)).items():
            if len(secs) > 1 or sid in defined:
                issues.append(f"{f}: {sid} defined more than once")
            defined[sid] = f
    referenced = set()
    for f in d.rglob("*.md"):
        if f.name != "_TEMPLATE.md":
            referenced |= {i for i in ID_RE.findall(read(f)) if not i.startswith("T-")}
    for i in sorted(referenced - set(defined)):
        issues.append(f"{i} is referenced but never defined")

    always = tokens(read(d / "CONTEXT.md"))
    print(f"Always-read set (CONTEXT.md) ≈ {always} tokens")
    if issues:
        print(f"{len(issues)} issue(s):\n  " + "\n  ".join(issues))
        return 1
    print("OK")
    return 0


def main(argv):
    cmds = {"init": (cmd_init, 1, 1), "brief": (cmd_brief, 1, 2),
            "claim": (cmd_claim, 3, 3), "check": (cmd_check, 1, 1)}
    if len(argv) < 2 or argv[1] not in cmds:
        print(__doc__)
        return 2
    fn, lo, hi = cmds[argv[1]]
    args = argv[2:]
    if not lo <= len(args) <= hi:
        print(__doc__)
        return 2
    return fn(*args)


if __name__ == "__main__":
    sys.exit(main(sys.argv))
