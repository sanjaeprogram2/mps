#!/usr/bin/env python3
"""부천 담당자 칸 데이터 전환. 기본은 계획만 출력하고 DB에 쓰지 않는다.

대상 21건: 2026-12-31 10:3x 에 검색어를 재해자에서 담당자로 바꾼 부천 팩스.
- keyword 를 백업 당시 재해자 이름으로 되돌리고 staff_name 에 그때 넣은 담당자를 넣는다.
- 현재 keyword 가 그때 넣은 담당자 이름과 같을 때만 바꾼다.
- 직원이 그 뒤에 검색어를 바꿨으면 건너뛴다.

나머지 부천 건(12/30 이후, 위 21건 제외):
- keyword 가 재해자 이름으로 보이더라도 ERP 담당자가 확실히 확인된 뒤에만 staff_name 을 채운다.
- 이 스크립트는 ERP 를 조회하지 않는다. 나머지 건은 계획만 적는다.

실행하지 말 것. --apply 는 구현하지 않았다.
"""
import json
from pathlib import Path

BACKUP = Path("/workspace/mps-manual-backup/bucheon-keyword_20261231_103232.json")
PLAN = Path("/workspace/mps-bucheon-keyword/plan.json")
OUT = Path("/workspace/mps-staff-column-mock/conversion-plan.json")

def main():
    backup = json.loads(BACKUP.read_text())
    plan = json.loads(PLAN.read_text())
    by_id = {f["id"]: f for f in backup["faxes"]}
    updates = [p for p in plan if p.get("action") == "update"]
    skips = [p for p in plan if p.get("action") != "update"]
    if len(updates) != 21:
        raise SystemExit(f"update 대상이 21건이 아닙니다: {len(updates)}")

    revert = []
    for p in updates:
        b = by_id[p["id"]]
        victim = (b.get("keyword") or p.get("victim_name") or "").strip()
        staff = (p.get("new_keyword") or "").strip()
        revert.append({
            "id": p["id"],
            "title": p.get("title"),
            "backup_keyword_victim": victim,
            "written_staff_keyword": staff,
            "when_current_keyword_equals": staff,
            "set_keyword": victim,
            "set_staff_name": staff,
            "guard": "현재 keyword 가 written_staff_keyword 와 같고, 부천지사이고, staff_name 이 비어 있을 때만",
            "sql": (
                "update public.faxes f set keyword = {victim}, staff_name = {staff}, staff_name_manual = false "
                "from public.clients c where c.id = f.client_id and c.name = '공정노무법인 부천지사' "
                "and f.id = {id} and f.keyword = {staff} "
                "and (f.staff_name is null or btrim(f.staff_name) = '') "
                "and coalesce(f.staff_name_manual, false) = false"
            ).format(
                victim=sql_lit(victim),
                staff=sql_lit(staff),
                id=sql_lit(p["id"]),
            ),
        })

    rest = []
    for p in skips:
        rest.append({
            "id": p["id"],
            "received_at": p.get("received_at"),
            "title": p.get("title"),
            "keyword": p.get("keyword"),
            "previous_reason": p.get("reason"),
            "action": "plan_only",
            "rule": "keyword 가 재해자 이름이고 ERP 담당자가 한 명으로 확실히 확인될 때만 staff_name 을 채운다. keyword 는 바꾸지 않는다. ERP 조회는 하지 않았다.",
        })

    out = {
        "mode": "plan_only",
        "executed": False,
        "branch": "공정노무법인 부천지사",
        "revert_21": revert,
        "rest_plan": rest,
        "notes": [
            "스크립트는 DB에 접속하지 않는다.",
            "21건은 현재 keyword 가 그때 넣은 담당자 이름과 같을 때만 되돌린다.",
            "2026-12-31 11시대 읽기 전용 조회에서는 21건 keyword 가 이미 재해자 이름이었다. 그 상태면 이 가드에 걸려 21건은 바뀌지 않고 staff_name 도 비어 있다. staff_name 만 채울지는 별도 승인이 필요하다.",
            "나머지 건은 ERP 담당자 확인 전에는 채우지 않는다.",
        ],
    }
    OUT.write_text(json.dumps(out, ensure_ascii=False, indent=2))
    print(json.dumps({"wrote": str(OUT), "revert_21": len(revert), "rest_plan": len(rest), "executed": False}, ensure_ascii=False))

def sql_lit(value):
    return "'" + str(value).replace("'", "''") + "'"

if __name__ == "__main__":
    main()
