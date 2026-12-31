import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  branchGroupOf,
  extractTitleName,
  syncStaffKeywords,
  titleNameLookupTarget,
  titleNamePatches,
  uniqueLookupVictim,
  victimLookupQuery,
  victimLookupUrl,
} from "../supabase/functions/_shared/fax-staff.js";

const SECRET = "test-secret";
const WED = "2026-12-31T02:00:00.000Z"; // 수요일 11:00 KST
const BUCHEON = "bc";

describe("문서명에서 이름 뽑기", () => {
  it("맨 앞 2~3자 이름을 뽑는다", () => {
    assert.deepEqual(extractTitleName("선영수 통장사본(발송)"), { name: "선영수" });
    assert.deepEqual(extractTitleName("김호 요양급여신청서(발)"), { name: "김호" });
    assert.deepEqual(extractTitleName("김창옥님 요양급여신청서(발신)"), { name: "김창옥" });
    assert.deepEqual(extractTitleName("최성구(임수택)불승인 통지서 및 공문 판정서"), { name: "최성구" });
    assert.deepEqual(extractTitleName("안상해(부평)업관"), { name: "안상해" });
  });
  it("같은 이름이 반복된 묶음 문서명은 그 이름으로 본다", () => {
    assert.deepEqual(extractTitleName("김도근 선택확인서 제출 요청, 김도근 소음성난청 보완요청"), { name: "김도근" });
    assert.deepEqual(extractTitleName("권영길 불승인 공문, 판정서"), { name: "권영길" });
  });
  it("문서 종류만 있거나 여러 명이거나 이름이 아니면 쓰지 않는다", () => {
    for (const t of ["자격이력내역서", "노무제공내역서", "진찰요구서", "자료보완요청", "재특진 선택확인서 요청",
      "마이데이터 제공 요구서", "FAX수신알림(발)", "2027년 교육 안내 공문", "이계옥 등 2명 고용신청(발송)",
      "이재술등 3명 고용신청(발송)", "고용일용 김흥봉", "LI TAIWEN 일용", "김철수 소견서, 이영희 소견서", ""]) {
      assert.equal(extractTitleName(t), null, t);
    }
  });
});

describe("지사 그룹과 조회 주소", () => {
  it("지사 그룹을 돌려준다", () => {
    assert.deepEqual(branchGroupOf("공정노무법인 시흥지사"), ["노원", "시흥", "하남"]);
    assert.deepEqual(branchGroupOf("공정노무법인 부천지사"), ["부천"]);
  });
  it("쿼리스트링을 인코딩해 서명 대상과 같게 만든다", () => {
    const q = victimLookupQuery("선영수", "공정노무법인 시흥지사", branchGroupOf("시흥지사"));
    assert.equal(q, "name=%EC%84%A0%EC%98%81%EC%88%98&branch=%EC%8B%9C%ED%9D%A5&group=%EB%85%B8%EC%9B%90%2C%EC%8B%9C%ED%9D%A5%2C%ED%95%98%EB%82%A8");
    assert.equal(victimLookupUrl("https://erp.example/api/intake/v1/fax", q), `https://erp.example/api/intake/v1/fax/victim-lookup?${q}`);
  });
  it("unique 이고 담당자가 있을 때만 쓴다", () => {
    assert.equal(uniqueLookupVictim({ result: "ambiguous" }), null);
    assert.equal(uniqueLookupVictim({ result: "unique", victim_name: "선영수", staff_name: "" }), null);
    assert.deepEqual(uniqueLookupVictim({ result: "unique", victim_name: "선영수", victim_branch: "시흥지사", staff_name: "박철" }),
      { victim_name: "선영수", victim_branch: "시흥지사", staff_name: "박철" });
  });
});

describe("이름 조회 대상", () => {
  const now = Date.parse(WED);
  const base = { id: "a", client_id: "sh", title: "선영수 통장사본(발송)", title_auto: false, keyword: "", erp_match: "info", folder: "inbox" };
  it("ERP 미연결이고 직원이 쓴 문서명이며 검색어가 비었으면 대상", () => {
    assert.equal(titleNameLookupTarget(base, BUCHEON, now), true);
    assert.equal(titleNameLookupTarget({ ...base, erp_match: "unclassified" }, BUCHEON, now), true);
    assert.equal(titleNameLookupTarget({ ...base, erp_match: null, first_checked_at: WED }, BUCHEON, now), true);
  });
  it("matched, 아직 확인 안 함, 자동 문서명, 직원 검색어, 이미 조회함은 대상이 아니다", () => {
    assert.equal(titleNameLookupTarget({ ...base, erp_match: "matched" }, BUCHEON, now), false);
    assert.equal(titleNameLookupTarget({ ...base, erp_match: null }, BUCHEON, now), false);
    assert.equal(titleNameLookupTarget({ ...base, title_auto: true }, BUCHEON, now), false);
    assert.equal(titleNameLookupTarget({ ...base, title_auto: true, title_manual: true }, BUCHEON, now), true);
    assert.equal(titleNameLookupTarget({ ...base, keyword: "박철" }, BUCHEON, now), false);
    assert.equal(titleNameLookupTarget({ ...base, keyword_manual: true }, BUCHEON, now), false);
    assert.equal(titleNameLookupTarget({ ...base, title_name_lookup_at: WED }, BUCHEON, now), false);
    assert.equal(titleNameLookupTarget({ ...base, title: "FAX수신알림(발)" }, BUCHEON, now), false);
  });
  it("부천은 담당자 칸이 비었는지 본다", () => {
    const b = { ...base, client_id: BUCHEON, keyword: "선영수", staff_name: null };
    assert.equal(titleNameLookupTarget(b, BUCHEON, now), true);
    assert.equal(titleNameLookupTarget({ ...b, staff_name: "김석운" }, BUCHEON, now), false);
    assert.equal(titleNameLookupTarget({ ...b, staff_name_manual: true }, BUCHEON, now), false);
  });
});

describe("이름 조회로 채울 칸", () => {
  it("다른 지사는 검색어에 담당자", () => {
    const p = titleNamePatches({ client_id: "sh", keyword: "" }, { victim_name: "선영수", victim_branch: "시흥지사", staff_name: "박철" }, "시흥지사", BUCHEON);
    assert.deepEqual(p.keyword, { keyword: "박철" });
    assert.equal(p.staff, null);
  });
  it("부천은 검색어에 재해자 이름, 담당자 칸에 담당자. 다른 지사 재해자면 (지사)", () => {
    const p = titleNamePatches({ client_id: BUCHEON, keyword: "", staff_name: "" }, { victim_name: "김관재", victim_branch: "금천지사", staff_name: "김민수" }, "부천지사", BUCHEON);
    assert.deepEqual(p.keyword, { keyword: "김관재(금천)" });
    assert.deepEqual(p.staff, { staff_name: "김민수" });
    const q = titleNamePatches({ client_id: BUCHEON, keyword: "이상용", keyword_manual: false, staff_name: "" }, { victim_name: "이상용", victim_branch: "부천지사", staff_name: "박희빈" }, "부천지사", BUCHEON);
    assert.equal(q.keyword, null);
    assert.deepEqual(q.staff, { staff_name: "박희빈" });
  });
  it("직원이 쓴 값은 덮어쓰지 않는다", () => {
    const p = titleNamePatches({ client_id: "sh", keyword: "직접" }, { victim_name: "선영수", staff_name: "박철" }, "시흥지사", BUCHEON);
    assert.equal(p.keyword, null);
    const q = titleNamePatches({ client_id: BUCHEON, keyword: "", keyword_manual: true, staff_name: "직접", staff_name_manual: true }, { victim_name: "이상용", staff_name: "박희빈" }, "부천지사", BUCHEON);
    assert.equal(q.keyword, null);
    assert.equal(q.staff, null);
  });
});

function harness(opts = {}) {
  const faxes = new Map((opts.faxes || []).map((f) => [f.id, { folder: "inbox", keyword: "", title: "", client_id: "sh", title_auto: false, received_at: "2026-12-31T01:00:00Z", first_checked_at: "2026-12-31T01:10:00Z", erp_match: "unclassified", ...f }]));
  const calls = { results: 0, lookups: [], keywords: [], staff: [], marked: [], missing: [], backoff: [], warns: [] };
  const looked = new Set(opts.looked || []);
  const branches = { sh: "공정노무법인 시흥지사", bc: "공정노무법인 부천지사", gc: "공정노무법인 금천지사" };
  const deps = {
    secret: SECRET,
    intakeUrl: "https://erp.example/api/intake/v1/fax",
    nowMs: () => Date.parse(WED),
    nowIso: () => WED,
    warn: (e) => calls.warns.push(e),
    isHoliday: async () => ({ holiday: false }),
    acquireLock: async () => ({ acquired: true }),
    releaseLock: async () => ({}),
    getCheckpoint: async () => ({ since: "2026-12-31T01:50:00.000Z", cutoff: "2026-12-30T00:00:00.000Z", erp_lookback_days: 7, ...(opts.checkpoint || {}) }),
    saveCheckpoint: async () => ({}),
    getBucheonId: async () => BUCHEON,
    listCandidates: async () => ({ rows: [] }),
    getResults: async () => { calls.results += 1; if (opts.resultsStatus) return { ok: false, status: opts.resultsStatus }; return { ok: true, status: 200, body: { items: [], next_since: "2026-12-31T01:55:00.000Z" } }; },
    getFaxes: async (ids) => ({ rows: ids.filter((id) => faxes.has(id)).map((id) => ({ ...faxes.get(id) })) }),
    getBranchName: async (id) => branches[id] || "",
    saveKeyword: async (id, patch, o) => {
      const f = faxes.get(id);
      if (String(f.keyword || "") !== "") return {};
      if (o && o.bucheon && f.keyword_manual) return {};
      f.keyword = patch.keyword; calls.keywords.push([id, patch.keyword]); return {};
    },
    saveStaffName: async (id, patch) => {
      const f = faxes.get(id);
      if (String(f.staff_name || "") !== "" || f.staff_name_manual) return {};
      f.staff_name = patch.staff_name; calls.staff.push([id, patch.staff_name]); return {};
    },
    setBackoff: async (u) => { calls.backoff.push(u); return {}; },
    listTitleNameCandidates: async () => opts.notReady ? { error: "no column" } : ({ rows: [...faxes.values()].map((f) => ({ ...f, title_name_lookup_at: looked.has(f.id) ? WED : null })) }),
    lookupVictims: async (url) => {
      calls.lookups.push(decodeURIComponent(url.split("?")[1]));
      if (opts.lookupThrow) throw opts.lookupThrow;
      if (opts.lookupStatus) return { ok: false, status: opts.lookupStatus, body: null };
      const name = new URL(url).searchParams.get("name");
      const answer = (opts.answers || {})[name];
      return { ok: true, status: 200, body: answer || { result: "none" } };
    },
    markTitleNameLookedUp: async (id) => { calls.marked.push(id); looked.add(id); return {}; },
    getTitleNameLookupState: async () => ({ missing: Boolean(opts.apiMissing) }),
    saveTitleNameLookupMissing: async (u) => { calls.missing.push(u); return {}; },
  };
  return { deps, calls, faxes };
}

const unique = (name, branch, staff) => ({ result: "unique", victim_name: name, victim_branch: branch, staff_name: staff });

describe("이름 조회 실행", () => {
  it("시흥 선영수: 한 명이면 빈 검색어에 담당자를 넣는다", async () => {
    const h = harness({ faxes: [{ id: "s", title: "선영수 통장사본(발송)", erp_match: "info" }], answers: { 선영수: unique("선영수", "시흥지사", "박철") } });
    const r = await syncStaffKeywords(h.deps);
    assert.equal(r.title_name_lookups, 1);
    assert.deepEqual(h.calls.keywords, [["s", "박철"]]);
    assert.deepEqual(h.calls.marked, ["s"]);
    assert.match(h.calls.lookups[0], /^name=선영수&branch=시흥&group=노원,시흥,하남$/);
  });

  it("부천은 검색어에 재해자 이름, 담당자 칸에 담당자", async () => {
    const h = harness({ faxes: [{ id: "b", client_id: "bc", title: "최성일 장해진단서", keyword: "" }], answers: { 최성일: unique("최성일", "부천지사", "김석운") } });
    await syncStaffKeywords(h.deps);
    assert.deepEqual(h.calls.keywords, [["b", "최성일"]]);
    assert.deepEqual(h.calls.staff, [["b", "김석운"]]);
  });

  it("이름 조회로 찾은 다른 지사 재해자도 부천 검색어에 '이름(금천)'으로 넣는다", async () => {
    for (const branch of ["금천지사", "금천", "(금천)"]) {
      const h = harness({
        faxes: [{ id: "b", client_id: "bc", title: "김관재(금천) 소견서", keyword: "" }],
        answers: { 김관재: unique("김관재", branch, "김민수") },
      });
      await syncStaffKeywords(h.deps);
      assert.deepEqual(h.calls.keywords, [["b", "김관재(금천)"]], branch);
      assert.deepEqual(h.calls.staff, [["b", "김민수"]], branch);
    }
  });

  it("동명이인(ambiguous)이나 없음이면 쓰지 않지만 다시 조회하지 않는다", async () => {
    const h = harness({ faxes: [{ id: "d", client_id: "bc", title: "최성일 장해진단서" }], answers: { 최성일: { result: "ambiguous" } } });
    await syncStaffKeywords(h.deps);
    assert.equal(h.calls.keywords.length + h.calls.staff.length, 0);
    assert.deepEqual(h.calls.marked, ["d"]);
    const again = await syncStaffKeywords(h.deps);
    assert.equal(again.title_name_lookups, 0);
  });

  it("한 실행에 최대 5건만 조회한다", async () => {
    const faxes = Array.from({ length: 8 }, (_, i) => ({ id: "f" + i, title: "선영수 통장사본", received_at: `2026-12-31T01:0${i}:00Z` }));
    const h = harness({ faxes, answers: { 선영수: unique("선영수", "시흥지사", "박철") } });
    const r = await syncStaffKeywords(h.deps);
    assert.equal(r.title_name_lookups, 5);
    assert.equal(h.calls.lookups.length, 5);
  });

  it("창구가 없으면(404) 조용히 건너뛰고 backoff 하지 않으며 조회 기록도 남기지 않는다", async () => {
    const h = harness({ faxes: [{ id: "s", title: "선영수 통장사본" }], lookupStatus: 404 });
    const r = await syncStaffKeywords(h.deps);
    assert.equal(r.title_name_skipped, "lookup_api_missing");
    assert.equal(h.calls.backoff.length, 0);
    assert.equal(h.calls.marked.length, 0);
    assert.equal(h.calls.missing.length, 1);
    assert.equal(h.calls.warns.filter((w) => w.event === "fax_staff_title_name").length, 0);
  });

  it("창구 없음이 기록돼 있으면 부르지 않는다", async () => {
    const h = harness({ faxes: [{ id: "s", title: "선영수 통장사본" }], apiMissing: true });
    await syncStaffKeywords(h.deps);
    assert.equal(h.calls.lookups.length, 0);
  });

  it("타임아웃이면 기존 backoff 를 따르고 조회 기록을 남기지 않는다", async () => {
    const err = new Error("t"); err.name = "TimeoutError";
    const h = harness({ faxes: [{ id: "s", title: "선영수 통장사본" }], lookupThrow: err });
    const r = await syncStaffKeywords(h.deps);
    assert.equal(r.title_name_skipped, "erp_timeout");
    assert.equal(h.calls.backoff.length, 1);
    assert.equal(h.calls.marked.length, 0);
  });

  it("결과 조회가 실패하면 이름 조회를 하지 않는다", async () => {
    const h = harness({ faxes: [{ id: "s", title: "선영수 통장사본" }], resultsStatus: 500 });
    h.deps.listCandidates = async () => ({ rows: [{ id: "s", received_at: "2026-12-31T01:00:00Z", keyword: "", title: "선영수 통장사본", folder: "inbox" }] });
    await syncStaffKeywords(h.deps);
    assert.equal(h.calls.lookups.length, 0);
  });

  it("backoff 중이면 이름 조회를 하지 않는다", async () => {
    const h = harness({ faxes: [{ id: "s", title: "선영수 통장사본" }], checkpoint: { backoff_until: "2026-12-31T02:05:00Z" } });
    await syncStaffKeywords(h.deps);
    assert.equal(h.calls.lookups.length, 0);
  });

  it("기록 칸이 없으면 조회하지 않는다", async () => {
    const h = harness({ faxes: [{ id: "s", title: "선영수 통장사본" }], notReady: true });
    const r = await syncStaffKeywords(h.deps);
    assert.equal(r.title_name_skipped, "not_ready");
    assert.equal(h.calls.lookups.length, 0);
  });

  it("조회하는 사이 직원이 검색어를 썼으면 덮어쓰지 않는다", async () => {
    const h = harness({ faxes: [{ id: "s", title: "선영수 통장사본" }], answers: { 선영수: unique("선영수", "시흥지사", "박철") } });
    const orig = h.deps.lookupVictims;
    h.deps.lookupVictims = async (u) => { h.faxes.get("s").keyword = "직원"; return orig(u); };
    await syncStaffKeywords(h.deps);
    assert.equal(h.faxes.get("s").keyword, "직원");
    assert.equal(h.calls.keywords.length, 0);
  });

  it("matched 이거나 직원이 쓴 검색어가 있거나 자동 문서명이면 조회하지 않는다", async () => {
    const h = harness({ faxes: [
      { id: "m", title: "선영수 통장사본", erp_match: "matched" },
      { id: "k", title: "선영수 통장사본", keyword: "박철" },
      { id: "a", title: "선영수 통장사본", title_auto: true },
    ] });
    await syncStaffKeywords(h.deps);
    assert.equal(h.calls.lookups.length, 0);
  });
});
