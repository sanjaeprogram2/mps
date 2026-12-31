#!/usr/bin/env python3
"""부천 담당자 칸 데이터 전환 계획. 기본은 계획만 만들고 DB에 쓰지 않는다.

부천 22건(대응표 bucheon_staff_for_column.json 의 id, victim, staff)은
2026-12-31 11:08 KST 에 검색어를 이미 재해자 이름으로 되돌렸다.
그래서 keyword 는 바꾸지 않는다.
- keyword 가 victim 과 같고, staff_name 이 비어 있고, staff_name_manual 이 아닐 때만
  staff_name 에 staff 를 넣는 UPDATE 문을 계획으로 적는다.

읽기 전용 점검:
- 12/30 이후 부천 팩스 가운데 keyword 가 ERP 담당자 이름으로 보이는 건을 찾는다.
  배포 전까지 이전 함수가 부천 검색어에 담당자 이름을 넣을 수 있다.
- 그런 건은 keyword 를 재해자 이름으로 바로잡고 staff_name 을 채우는 계획만 적는다.
  재해자 이름을 하나로 정할 수 없으면 계획에 넣지 않고 따로 적는다.

--apply 는 없다. 이 스크립트는 UPDATE 를 실행하지 않는다.
운영 조회는 read_only 로만 하고 file_data 는 읽지 않는다.
"""
import json
import os
import sys
import urllib.request
from pathlib import Path

MAP = Path("/workspace/mps-bucheon-keyword/bucheon_staff_for_column.json")
REVERT_BACKUP = Path("/workspace/mps-manual-backup/bucheon-revert_20261231_110826.json")
OUT = Path("/workspace/mps-staff-column-mock/conversion-plan-v2.json")
BRANCH = "공정노무법인 부천지사"
SINCE = "2026-12-30 00:00+09"


def sql_lit(value):
    return "'" + str(value).replace("'", "''") + "'"


def query_readonly(sql):
    low = sql.lower()
    if "file_data" in low:
        raise SystemExit("file_data 는 읽지 않습니다")
    if any(word in low for word in ("update ", "insert ", "delete ", "alter ", "drop ", "truncate ")):
        raise SystemExit("읽기 전용 조회만 합니다")
    token = os.environ.get("SUPABASE_ACCESS_TOKEN")
    if not token:
        raise SystemExit("SUPABASE_ACCESS_TOKEN 이 없습니다")
    req = urllib.request.Request(
        "https://api.supabase.com/v1/projects/rixdncndqihpmausfwwq/database/query",
        data=json.dumps({"query": sql, "read_only": True}).encode(),
        method="POST",
        headers={"Authorization": "Bearer " + token, "Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=60) as res:
        return json.loads(res.read().decode())


def load_rows():
    cols = query_readonly(
        "select column_name from information_schema.columns "
        "where table_schema='public' and table_name='faxes' "
        "and column_name in ('staff_name','staff_name_manual','keyword_manual')"
    )
    have = {c["column_name"] for c in cols}
    staff_expr = "f.staff_name" if "staff_name" in have else "null::text"
    manual_expr = "coalesce(f.staff_name_manual, false)" if "staff_name_manual" in have else "false"
    kmanual_expr = "coalesce(f.keyword_manual, false)" if "keyword_manual" in have else "false"
    sql = f"""
    select f.id, f.received_at, f.folder, f.keyword, f.title,
           {staff_expr} as staff_name,
           {manual_expr} as staff_name_manual,
           {kmanual_expr} as keyword_manual
    from public.faxes f
    join public.clients c on c.id = f.client_id
    where c.name = {sql_lit(BRANCH)}
      and f.received_at >= {sql_lit(SINCE)}
    order by f.received_at
    """
    return query_readonly(sql), sorted(have)


def victim_from_title(title, victims):
    text = str(title or "")
    hits = sorted({v for v in victims if v and v in text}, key=len, reverse=True)
    if len(hits) == 1:
        return hits[0]
    return ""


def main():
    mapping = json.loads(MAP.read_text())
    if len(mapping) != 22:
        raise SystemExit(f"대응표가 22건이 아닙니다: {len(mapping)}")
    rows, staff_cols = load_rows()
    by_id = {r["id"]: r for r in rows}
    staff_names = {(m.get("staff") or "").strip() for m in mapping if (m.get("staff") or "").strip()}
    # 다른 지사는 검색어에 ERP 담당자를 넣는다. 거기 쓰인 이름도 담당자 이름 후보로 본다.
    others = query_readonly(
        "select distinct btrim(f.keyword) as kw from public.faxes f "
        "join public.clients c on c.id = f.client_id "
        "where c.name <> " + sql_lit(BRANCH) + " and f.received_at >= " + sql_lit(SINCE) +
        " and coalesce(btrim(f.keyword), '') <> ''"
    )
    for o in others:
        kw = (o.get("kw") or "").strip()
        if kw and " " not in kw and "/" not in kw and len(kw) <= 4:
            staff_names.add(kw)
    staff_names = sorted(staff_names)
    victims = sorted({(m.get("victim") or "").strip() for m in mapping if (m.get("victim") or "").strip()})
    # 부천 검색어에 이미 들어 있는 재해자 이름도 후보로 둔다. 담당자 이름과 겹치면 판단하지 않는다.
    for r in rows:
        kw = (r.get("keyword") or "").strip()
        if kw and kw not in staff_names:
            victims.append(kw)
    victims = sorted(set(victims))

    fill = []
    skipped = []
    for m in mapping:
        row = by_id.get(m["id"])
        victim = (m.get("victim") or "").strip()
        staff = (m.get("staff") or "").strip()
        if not row:
            skipped.append({"id": m["id"], "reason": "12/30 이후 부천 팩스에서 찾지 못함"})
            continue
        keyword = (row.get("keyword") or "").strip()
        staff_name = (row.get("staff_name") or "").strip()
        manual = bool(row.get("staff_name_manual"))
        if keyword != victim:
            skipped.append({
                "id": m["id"], "keyword": keyword, "victim": victim, "staff": staff,
                "reason": "keyword 가 재해자 이름과 다름. 아래 자동 담당자 점검에서 따로 본다" if keyword in staff_names else "keyword 가 재해자 이름과 다름. 직원이 바꿨을 수 있어 건드리지 않음",
            })
            continue
        if staff_name or manual:
            skipped.append({
                "id": m["id"], "keyword": keyword, "staff_name": staff_name,
                "staff_name_manual": manual,
                "reason": "staff_name 이 이미 있거나 직원이 정한 칸",
            })
            continue
        fill.append({
            "id": m["id"],
            "received_at": row.get("received_at"),
            "title": row.get("title"),
            "keyword": keyword,
            "victim": victim,
            "set_staff_name": staff,
            "keyword_change": None,
            "sql": (
                "update public.faxes f set staff_name = {staff} "
                "from public.clients c where c.id = f.client_id and c.name = {branch} "
                "and f.id = {id} and btrim(coalesce(f.keyword, '')) = {victim} "
                "and (f.staff_name is null or btrim(f.staff_name) = '') "
                "and coalesce(f.staff_name_manual, false) = false"
            ).format(
                staff=sql_lit(staff),
                branch=sql_lit(BRANCH),
                id=sql_lit(m["id"]),
                victim=sql_lit(victim),
            ),
        })

    mapped = {m["id"]: m for m in mapping}
    auto_staff = []
    unresolved = []
    for row in rows:
        if row.get("folder") == "trash":
            continue
        keyword = (row.get("keyword") or "").strip()
        if not keyword or keyword not in staff_names:
            continue
        if bool(row.get("keyword_manual")):
            unresolved.append({
                "id": row["id"], "keyword": keyword, "title": row.get("title"),
                "reason": "직원이 검색어를 저장한 것으로 표시되어 바로잡지 않음",
            })
            continue
        known = mapped.get(row["id"])
        victim = (known.get("victim") or "").strip() if known else ""
        staff = (known.get("staff") or "").strip() if known else keyword
        if not victim:
            victim = victim_from_title(row.get("title"), victims)
        if not victim or victim == keyword:
            unresolved.append({
                "id": row["id"], "keyword": keyword, "title": row.get("title"),
                "received_at": row.get("received_at"),
                "reason": "재해자 이름을 하나로 정하지 못함. 계획에 넣지 않음",
            })
            continue
        staff_name = (row.get("staff_name") or "").strip()
        manual = bool(row.get("staff_name_manual"))
        auto_staff.append({
            "id": row["id"],
            "received_at": row.get("received_at"),
            "title": row.get("title"),
            "keyword": keyword,
            "victim": victim,
            "staff": staff,
            "set_keyword": victim,
            "set_staff_name": None if (staff_name or manual) else staff,
            "action": "plan_only",
            "sql": (
                "update public.faxes f set keyword = {victim}"
                + ("" if (staff_name or manual) else ", staff_name = {staff}")
                + " from public.clients c where c.id = f.client_id and c.name = {branch} "
                "and f.id = {id} and btrim(coalesce(f.keyword, '')) = {current} "
                "and coalesce(f.keyword_manual, false) = false"
                + ("" if (staff_name or manual) else " and (f.staff_name is null or btrim(f.staff_name) = '') and coalesce(f.staff_name_manual, false) = false")
            ).format(
                victim=sql_lit(victim),
                staff=sql_lit(staff),
                branch=sql_lit(BRANCH),
                id=sql_lit(row["id"]),
                current=sql_lit(keyword),
            ),
        })

    out = {
        "mode": "plan_only",
        "executed": False,
        "branch": BRANCH,
        "staff_columns_present": staff_cols,
        "mapped_22": len(mapping),
        "fill_staff_name_only": fill,
        "skipped_mapped": skipped,
        "auto_staff_keyword_found": auto_staff,
        "auto_staff_keyword_unresolved": unresolved,
        "known_staff_names_used_for_check": staff_names,
        "notes": [
            "keyword 는 22건에서 바꾸지 않는다. 11:08 KST 에 이미 재해자 이름으로 되돌렸다.",
            "staff_name 은 keyword 가 victim 과 같고 비어 있으며 수동 표시가 아닐 때만 넣는다.",
            "자동으로 담당자 이름이 들어간 검색어는 찾아서 재해자 이름으로 바로잡는 계획만 적는다.",
            "이 스크립트는 DB에 쓰지 않는다.",
            "담당자 이름 점검은 대응표에 나온 담당자 이름만 본다. 다른 담당자 이름이 검색어에 있으면 이 목록만으로는 못 찾는다.",
        ],
    }
    OUT.write_text(json.dumps(out, ensure_ascii=False, indent=2))
    print(json.dumps({
        "wrote": str(OUT),
        "executed": False,
        "fill_staff_name_only": len(fill),
        "skipped_mapped": len(skipped),
        "auto_staff_keyword_found": len(auto_staff),
        "auto_staff_keyword_unresolved": len(unresolved),
        "staff_columns_present": staff_cols,
    }, ensure_ascii=False))


if __name__ == "__main__":
    if "--apply" in sys.argv:
        raise SystemExit("--apply 는 없습니다. 계획만 만듭니다.")
    main()
