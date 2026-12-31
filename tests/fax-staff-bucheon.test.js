
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  syncStaffKeywords,
  victimKeywordPatch,
  staffNamePatch,
  faxNeedsFill,
  keywordPatch,
} from "../supabase/functions/_shared/fax-staff.js";

const SECRET = "test-secret";
const WED = "2026-12-30T01:00:00.000Z";
const BUCHEON = "bucheon-id";

function harness(opts = {}) {
  const now = opts.now || WED;
  const faxes = new Map((opts.faxes || []).map((f) => [f.id, { folder: "inbox", keyword: "", title: "", client_id: "other", staff_name: "", staff_name_manual: false, keyword_manual: false, ...f }]));
  const calls = { urls: [], keywords: [], staff: [], checkpoint: [] };
  let checkpoint = { since: "2026-12-30T00:00:00.000Z", cutoff: "2026-12-30T00:00:00.000Z", erp_lookback_days: 2 };
  const deps = {
    secret: SECRET,
    intakeUrl: "https://erp.example/api/intake/v1/fax",
    nowMs: () => Date.parse(now),
    nowIso: () => new Date(Date.parse(now)).toISOString(),
    log: () => {},
    warn: () => {},
    isHoliday: async () => ({ holiday: false }),
    acquireLock: async () => ({ acquired: true }),
    releaseLock: async () => ({}),
    getCheckpoint: async () => checkpoint,
    saveCheckpoint: async (row) => { calls.checkpoint.push(row); checkpoint = { ...checkpoint, ...row }; return {}; },
    getBucheonId: async () => BUCHEON,
    listCandidates: async (cutoff) => ({
      rows: [...faxes.values()].filter((f) => Date.parse(f.received_at) >= Date.parse(cutoff)).map((f) => ({ ...f })),
    }),
    getResults: async (url) => {
      calls.urls.push(url);
      return { ok: true, status: 200, body: { items: opts.items || [], next_since: opts.next_since || "2026-12-30T01:00:00Z" } };
    },
    getFaxes: async (ids) => ({ rows: ids.filter((id) => faxes.has(id)).map((id) => ({ ...faxes.get(id) })) }),
    getBranchName: async (id) => id === BUCHEON ? "공정노무법인 부천지사" : "시흥지사",
    loadPatterns: async () => [],
    savePattern: async () => ({}),
    markLearned: async () => ({}),
    saveKeyword: async (id, patch) => {
      const f = faxes.get(id);
      if (String(f.keyword || "") !== "") return {};
      if (f.client_id === BUCHEON && f.keyword_manual) return {};
      f.keyword = patch.keyword;
      calls.keywords.push({ id, patch });
      return {};
    },
    saveStaffName: async (id, patch) => {
      const f = faxes.get(id);
      if (f.staff_name_manual) return {};
      if (String(f.staff_name || "") !== "") return {};
      f.staff_name = patch.staff_name;
      calls.staff.push({ id, patch });
      return {};
    },
    saveTitle: async (id, patch) => {
      const f = faxes.get(id);
      if (String(f.title || "") !== "") return {};
      f.title = patch.title;
      return {};
    },
    markChecked: async () => ({}),
    setBackoff: async () => ({}),
    saveScan: async () => ({}),
    saveRecheckAt: async () => ({}),
    saveErpAnswers: async () => ({}),
  };
  return { deps, calls, faxes };
}

const matched = (id, extra = {}) => ({ mps_doc_id: id, match: "matched", staff_name: "박희빈", victim_name: "김정수", doc_kind: "자격이력", updated_at: "2026-12-30T00:30:00Z", ...extra });

describe("부천 담당자 칸", () => {
  it("부천은 검색어에 재해자, 담당자 칸에 담당자를 넣는다", async () => {
    const h = harness({
      faxes: [{ id: "b", client_id: BUCHEON, received_at: "2026-12-30T00:10:00Z" }],
      items: [matched("b")],
    });
    await syncStaffKeywords(h.deps);
    assert.equal(h.faxes.get("b").keyword, "김정수");
    assert.equal(h.faxes.get("b").staff_name, "박희빈");
  });

  it("다른 지사는 검색어에 담당자를 넣고 담당자 칸은 건드리지 않는다", async () => {
    const h = harness({
      faxes: [{ id: "o", client_id: "other", received_at: "2026-12-30T00:10:00Z" }],
      items: [matched("o")],
    });
    await syncStaffKeywords(h.deps);
    assert.equal(h.faxes.get("o").keyword, "박희빈");
    assert.equal(h.faxes.get("o").staff_name, "");
    assert.equal(h.calls.staff.length, 0);
  });

  it("부천에서 직원이 쓴 검색어와 담당자는 덮어쓰지 않는다", async () => {
    const h = harness({
      faxes: [{ id: "b", client_id: BUCHEON, keyword: "직원이 쓴 검색어", title: "문서", staff_name: "직원담당", received_at: "2026-12-30T00:10:00Z" }],
      items: [matched("b")],
    });
    await syncStaffKeywords(h.deps);
    assert.equal(h.faxes.get("b").keyword, "직원이 쓴 검색어");
    assert.equal(h.faxes.get("b").staff_name, "직원담당");
  });

  it("부천에서 직원이 비워 둔 담당자 칸은 다시 채우지 않는다", async () => {
    const h = harness({
      faxes: [{ id: "b", client_id: BUCHEON, keyword: "김정수", title: "문서", staff_name: "", staff_name_manual: true, received_at: "2026-12-30T00:10:00Z" }],
      items: [matched("b")],
    });
    await syncStaffKeywords(h.deps);
    assert.equal(h.faxes.get("b").staff_name, "");
    assert.equal(faxNeedsFill(h.faxes.get("b"), BUCHEON), false);
  });

  it("부천은 검색어와 문서명이 있어도 담당자 칸이 비면 채울 대상이다", () => {
    assert.equal(faxNeedsFill({ client_id: BUCHEON, keyword: "김정수", title: "문서", staff_name: "" }, BUCHEON), true);
    assert.equal(faxNeedsFill({ client_id: "other", keyword: "박희빈", title: "문서", staff_name: "" }, BUCHEON), false);
  });

  it("재해자가 확인되고 담당자가 없어도 부천 검색어는 재해자로 채운다", async () => {
    const h = harness({
      faxes: [{ id: "b", client_id: BUCHEON, received_at: "2026-12-30T00:10:00Z" }],
      items: [matched("b", { staff_name: "" })],
    });
    await syncStaffKeywords(h.deps);
    assert.equal(h.faxes.get("b").keyword, "김정수");
    assert.equal(h.faxes.get("b").staff_name, "");
  });

  it("수동 검색어 표시가 있으면 빈 검색어도 다시 넣지 않는다", () => {
    assert.equal(victimKeywordPatch({ keyword: "", keyword_manual: true }, { victim_name: "김정수" }, "부천지사"), null);
    assert.deepEqual(victimKeywordPatch({ keyword: "" }, { victim_name: "김정수" }, "부천지사"), { keyword: "김정수" });
    assert.equal(staffNamePatch({ staff_name: "", staff_name_manual: true }, "박희빈"), null);
    assert.deepEqual(keywordPatch({ keyword: "" }, "박희빈"), { keyword: "박희빈" });
  });
});

describe("부천 검색어의 다른 지사 표시", () => {
  it("ERP victim_branch 의 '지사'를 떼고, 이미 짧은 표시면 그대로 쓴다", () => {
    for (const branch of ["금천지사", "금천", "(금천)", "(금천지사)", "공정노무법인 금천지사"]) {
      assert.deepEqual(
        victimKeywordPatch({ keyword: "" }, { victim_name: "김관재", victim_branch: branch }, "공정노무법인 부천지사"),
        { keyword: "김관재(금천)" },
        branch,
      );
    }
  });
  it("이름에 이미 다른 지사 표시가 있으면 중복해서 붙이지 않는다", () => {
    assert.deepEqual(victimKeywordPatch({ keyword: "" }, { victim_name: "김관재(금천)", victim_branch: "금천지사" }, "부천지사"), { keyword: "김관재(금천)" });
    assert.deepEqual(victimKeywordPatch({ keyword: "" }, { victim_name: "김관재(금천지사)", victim_branch: "(금천)" }, "부천지사"), { keyword: "김관재(금천)" });
    assert.deepEqual(victimKeywordPatch({ keyword: "" }, { victim_name: "김관재(금천지사)" }, "부천지사"), { keyword: "김관재(금천)" });
    assert.deepEqual(victimKeywordPatch({ keyword: "" }, { victim_name: "김금순(530902)", victim_branch: "부천" }, "부천지사"), { keyword: "김금순(530902)" });
  });
  it("같은 지사면 표시를 붙이지 않고, 직원이 쓴 검색어는 건드리지 않는다", () => {
    for (const branch of ["부천지사", "부천", "(부천)"]) {
      assert.deepEqual(victimKeywordPatch({ keyword: "" }, { victim_name: "김관재", victim_branch: branch }, "공정노무법인 부천지사"), { keyword: "김관재" });
    }
    const item = { victim_name: "김관재", victim_branch: "금천지사" };
    assert.equal(victimKeywordPatch({ keyword: "직원값" }, item, "부천지사"), null);
    assert.equal(victimKeywordPatch({ keyword: "", keyword_manual: true }, item, "부천지사"), null);
  });
  it("ERP 결과 동기화에서도 부천 검색어에 '김관재(금천)'을 넣는다", async () => {
    const h = harness({
      faxes: [
        { id: "b", client_id: BUCHEON, received_at: "2026-12-30T00:10:00Z" },
        { id: "c", client_id: BUCHEON, received_at: "2026-12-30T00:11:00Z" },
      ],
      items: [
        matched("b", { victim_name: "김관재", victim_branch: "금천지사" }),
        matched("c", { victim_name: "김관재", victim_branch: "(금천)" }),
      ],
    });
    await syncStaffKeywords(h.deps);
    assert.equal(h.faxes.get("b").keyword, "김관재(금천)");
    assert.equal(h.faxes.get("c").keyword, "김관재(금천)");
  });
});
