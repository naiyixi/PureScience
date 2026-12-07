#!/usr/bin/env python3
"""渲染与校验中文临床文档骨架。

只做两件事，且都不联网：

  --check    读 templates/contract.json，逐份核对骨架文件在不在、必备章节标题在不在、
             占位语法有没有写坏、引文占位够不够数；
  --template 把一份骨架渲染成成稿：`{{var:字段}}` / `{{?var:字段}}` 用 --set 给的值替换，
             `{{cite:键}}` 永远保留（引文由引用功能或作者补齐）。

章节清单只有 templates/contract.json 一份 —— 仓库测试读的是同一份，两边不会各说各话。

退出码：0 通过；1 结构契约不满足；2 仅 --strict 下「必填字段未填」。
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

PLACEHOLDER = re.compile(r"\{\{([^{}]*)\}\}")
FIELD = re.compile(r"^(\??)var:([^\s{}]+)$")
CITATION = re.compile(r"^cite:([^\s{}]+)$")


def load_contract(root: Path) -> dict:
    path = root / "templates" / "contract.json"
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        raise SystemExit(f"结构契约不存在：{path}")
    except json.JSONDecodeError as error:
        raise SystemExit(f"结构契约不是合法 JSON（{path}）：{error}")


def scan(text: str) -> tuple[list[tuple[int, str]], list[tuple[int, str]], list[tuple[int, str]]]:
    """返回 (字段占位, 引文占位, 写坏的占位)，各自带行号。"""
    fields: list[tuple[int, str]] = []
    citations: list[tuple[int, str]] = []
    broken: list[tuple[int, str]] = []
    for number, line in enumerate(text.splitlines(), start=1):
        for match in PLACEHOLDER.finditer(line):
            token = match.group(1)
            field = FIELD.match(token)
            if field:
                fields.append((number, field.group(2)))
                continue
            citation = CITATION.match(token)
            if citation:
                citations.append((number, citation.group(1)))
                continue
            broken.append((number, match.group(0)))
    return fields, citations, broken


def headings(text: str) -> set[str]:
    found = set()
    for line in text.splitlines():
        if line.startswith("## "):
            found.add(line[3:].strip())
    return found


def check(root: Path, contract: dict, only: str | None) -> list[str]:
    problems: list[str] = []
    for entry in contract.get("templates", []):
        if only and entry["template"] != only:
            continue
        path = root / "templates" / entry["file"]
        label = f"{entry['template']} ({entry['file']})"
        if not path.is_file():
            problems.append(f"{label}: 骨架文件不存在")
            continue
        text = path.read_text(encoding="utf-8")
        present = headings(text)
        required_sections = entry.get("requiredSections", [])
        satisfied = sum(1 for section in required_sections if section in present)
        for section in required_sections:
            if section not in present:
                problems.append(f"{label}: 缺少必备章节「## {section}」")
        fields, citations, broken = scan(text)
        for number, token in broken:
            problems.append(f"{label}: 第 {number} 行占位写法不合法：{token}")
        required = entry.get("minCitations", 0)
        if len(citations) < required:
            problems.append(
                f"{label}: 引文占位 {len(citations)} 个，少于契约要求的 {required} 个"
            )
        if not fields:
            problems.append(f"{label}: 一个字段占位都没有 —— 空白骨架也要逐处留位")
        print(
            f"  {entry['template']:<12} 章节 {satisfied}/{len(required_sections)}"
            f" · 字段 {len(fields)} · 引文 {len(citations)}"
        )
    return problems


def render(root: Path, contract: dict, name: str, values: dict[str, str]) -> tuple[str, list[str]]:
    entry = next((e for e in contract.get("templates", []) if e["template"] == name), None)
    if entry is None:
        raise SystemExit(f"没有叫 {name} 的骨架；用 --list 看可用的名字")
    text = (root / "templates" / entry["file"]).read_text(encoding="utf-8")

    unfilled: list[str] = []

    def replace(match: re.Match[str]) -> str:
        token = match.group(1)
        field = FIELD.match(token)
        if not field:
            return match.group(0)  # 引文占位原样保留
        optional, key = field.group(1) == "?", field.group(2)
        if key in values:
            return values[key]
        if not optional:
            unfilled.append(key)
        return match.group(0)

    return PLACEHOLDER.sub(replace, text), unfilled


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="渲染 / 校验中文临床文档骨架")
    parser.add_argument("--root", default=str(Path(__file__).resolve().parent.parent),
                        help="技能根目录（默认是本脚本的上一级）")
    parser.add_argument("--list", action="store_true", help="列出可用的骨架")
    parser.add_argument("--check", action="store_true", help="校验结构契约")
    parser.add_argument("--template", help="要渲染的骨架名字")
    parser.add_argument("--out", help="成稿写到哪里")
    parser.add_argument("--set", action="append", default=[], metavar="字段=值",
                        help="填入一个字段，可重复")
    parser.add_argument("--strict", action="store_true", help="必填字段未填即以退出码 2 结束")
    parser.add_argument("--only", help="--check 时只校验其中一份")
    args = parser.parse_args(argv)

    root = Path(args.root)
    contract = load_contract(root)

    if args.list:
        for entry in contract.get("templates", []):
            print(f"{entry['template']:<12} {entry['title']:<12} {entry['file']}")
        return 0

    if args.check:
        print(f"校验 {root / 'templates'} …")
        problems = check(root, contract, args.only)
        if problems:
            for problem in problems:
                print(f"✗ {problem}", file=sys.stderr)
            return 1
        print("✓ 结构契约满足")
        return 0

    if not args.template:
        parser.error("要么 --check，要么 --list，要么给 --template 渲染一份")

    values: dict[str, str] = {}
    for pair in args.set:
        if "=" not in pair:
            parser.error(f"--set 要写成 字段=值，收到的是：{pair}")
        key, value = pair.split("=", 1)
        values[key.strip()] = value

    text, unfilled = render(root, contract, args.template, values)

    if args.out:
        Path(args.out).write_text(text, encoding="utf-8")
        print(f"✓ 已写入 {args.out}")
    else:
        sys.stdout.write(text)

    unique = sorted(dict.fromkeys(unfilled))
    if unique:
        print(f"未填的必填字段 {len(unique)} 个：" + "、".join(unique), file=sys.stderr)
        if args.strict:
            return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
