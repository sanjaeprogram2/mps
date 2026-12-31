import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { signRawBody } from "../supabase/functions/_shared/erp-forward.js";
import {
  faxIsNewEnough,
  keywordPatch,
  resultsQuery,
  shouldApplyStaff,
  signResultsQuery,
  syncStaffKeywords,
  buildFaxTitle,
  titlePatch,
  titleSuffix,
  kstDay,
  STAFF_RESULT_LIMIT,
} from "../supabase/functions/_shared/fax-staff.js";

const SECRET = "test-secret";
// 2026-12-30 수요일 10:00 KST
const WED = "2026-12-30T01:00:00.000Z";

describe("ERP 결과 조회 서명", () => {
  it("since 를 encodeURIComponent 로 인코딩하고 같은 문자열로 서명한다", async () => {
    const since = "2026-12-30T08:00:00.000+00:00";
    const query = resultsQuery(since, 50);
    assert.equal(query, "since=2026-12-30T08%3A00%3A00.000%2B00%3A00&limit=50");
    const signed = await signResultsQuery(SECRET, 1800000000, since, 50);
    const expected = await signRawBody(SECRET, 1800000000, new TextEncoder().encode(query));
    assert.equal(signed.signature, expected);
  });

  it("한 번에 받는 수는 15이고 200을 넘지 않는다", () => {
    assert.equal(STAFF_RESULT_LIMIT, 15);
    assert.equal(resultsQuery("2026-12-30T08:00:00Z"), "since=2026-12-30T08%3A00%3A00Z&limit=15");
    assert.match(resultsQuery("2026-12-30T08:00:00Z", 500), /limit=200$/);
  });
});

describe("담당자 검색어", () => {
  it("matched 이고 담당자 이름이 있을 때만 반영한다", () => {
    assert.equal(shouldApplyStaff({ match: "matched", staff_name: "안재훈", mps_doc_id: "1" }), true);
    assert.equal(shouldApplyStaff({ match: "unmatched", staff_name: "안재훈", mps_doc_id: "1" }), false);
    assert.equal(shouldApplyStaff({ match: "matched", staff_name: "", mps_doc_id: "1" }), false);
  });

  it("체크포인트보다 먼저 받은 팩스는 새 팩스가 아니다", () => {
    assert.equal(faxIsNewEnough({ received_at: "2026-12-30T07:00:00Z" }, "2026-12-30T08:00:00Z"), false);
    assert.equal(faxIsNewEnough({ received_at: "2026-12-30T09:00:00Z" }, "2026-12-30T08:00:00Z"), true);
  });

  it("검색어가 비어 있을 때만 담당자 이름을 넣는다", () => {
    assert.deepEqual(keywordPatch({ keyword: "" }, "안재훈"), { keyword: "안재훈" });
    assert.deepEqual(keywordPatch({ keyword: null }, "안재훈"), { keyword: "안재훈" });
    assert.equal(keywordPatch({ keyword: "김민수" }, "안재훈"), null);
  });
});

describe("문서명", () => {
  it("대표 규칙 종류는 ERP 제안 제목을 그대로 쓴다", () => {
    assert.equal(buildFaxTitle({ doc_kind: "자격이력", title_suggestion: "김관재 고용보험", victim_name: "김관재" }, "시흥지사", []), "김관재 고용보험");
  });

  it("다른 지사 재해자는 이름 뒤에 지사를 붙이고 배운 표기를 쓴다", () => {
    const title = buildFaxTitle(
      { doc_kind: "특진", victim_name: "오만춘", victim_branch: "부평지사" },
      "시흥지사",
      [{ doc_kind: "특진", suffix: "난청특진 OO병원", count: 3 }],
    );
    assert.equal(title, "오만춘(부평지사) 난청특진 OO병원");
  });

  it("직원이 적은 문서명에서 이름과 지사와 끝 숫자를 떼어 표기를 배운다", () => {
    assert.equal(titleSuffix("박영남 소견서(발)", "박영남"), "소견서(발)");
    assert.equal(titleSuffix("오만춘(부평지사) 난청특진 OO병원 2", "오만춘"), "난청특진 OO병원");
  });

  it("직원이 적은 문서명은 비어 있지 않으면 바꾸지 않는다", () => {
    assert.equal(titlePatch({ title: "박영남 소견서(발)" }, "박영남 소견서"), null);
    assert.deepEqual(titlePatch({ title: "" }, "김관재 고용보험"), { title: "김관재 고용보험", title_auto: true });
  });
});

/** 메모리 가짜 DB. faxes 행과 호출 기록을 가진다. */
function harness(opts = {}) {
  const now = opts.now || WED;
  const faxes = new Map((opts.faxes || []).map((f) => [f.id, { folder: "inbox", keyword: "", title: "", client_id: "c1", ...f }]));
  const checks = new Map(Object.entries(opts.checks || {}));
  const lastChecks = new Map(Object.entries(opts.lastChecks || {}));
  const state = { backoff: [], scan: [] };
  const calls = { erp: [], urls: [], keywords: [], titles: [], learned: [], patterns: [], marked: [], logs: [], warns: [], lock: 0, unlock: 0, checkpoint: [] };
  let checkpoint = opts.checkpoint === undefined
    ? { since: "2026-12-30T00:00:00.000Z", cutoff: "2026-12-30T00:00:00.000Z", erp_lookback_days: 2 }
    : opts.checkpoint;
  const pages = opts.pages || [{ items: opts.items || [], next_since: opts.next_since }];
  const deps = {
    secret: SECRET,
    intakeUrl: "https://erp.example/api/intake/v1/fax",
    nowMs: () => Date.parse(now),
    nowIso: () => new Date(Date.parse(now)).toISOString(),
    log: (e) => calls.logs.push(e),
    warn: (e) => calls.warns.push(e),
    isHoliday: async (day) => ({ holiday: (opts.holidays || []).includes(day) }),
    acquireLock: async () => { calls.lock += 1; return { acquired: !opts.locked }; },
    releaseLock: async () => { calls.unlock += 1; return {}; },
    getCheckpoint: async () => checkpoint,
    saveCheckpoint: async (row) => { calls.checkpoint.push(row); checkpoint = { ...checkpoint, ...row }; return opts.checkpointError ? { error: "x" } : {}; },
    listCandidates: async (cutoff) => ({
      rows: [...faxes.values()]
        .filter((f) => Date.parse(f.received_at) >= Date.parse(cutoff))
        .map((f) => ({ ...f, first_checked_at: checks.get(f.id) || null, last_checked_at: lastChecks.get(f.id) || null })),
    }),
    getResults: async (url) => {
      calls.urls.push(url);
      const page = pages[Math.min(calls.urls.length - 1, pages.length - 1)];
      if (opts.erpThrow) throw opts.erpThrow;
      if (opts.erpStatus) return { ok: false, status: opts.erpStatus, body: null };
      return { ok: true, status: 200, body: page };
    },
    getFaxes: async (ids) => ({ rows: ids.filter((id) => faxes.has(id)).map((id) => ({ ...faxes.get(id) })) }),
    getBranchName: async () => "시흥지사",
    loadPatterns: async () => [],
    savePattern: async (k, s) => { calls.patterns.push([k, s]); return {}; },
    markLearned: async (id) => { calls.learned.push(id); return {}; },
    saveKeyword: async (id, patch) => {
      if (opts.failKeyword === id) return { error: "boom" };
      const f = faxes.get(id);
      if (f.folder === "trash") return {};
      if (String(f.keyword || "") !== "") return {};
      f.keyword = patch.keyword;
      calls.keywords.push({ id, patch });
      return {};
    },
    saveTitle: async (id, patch) => {
      if (opts.failTitle === id) return { error: "boom" };
      const f = faxes.get(id);
      if (f.folder === "trash") return {};
      if (String(f.title || "") !== "") return {};
      f.title = patch.title;
      calls.titles.push({ id, patch });
      return {};
    },
    markChecked: async (ids, at) => {
      for (const id of ids) {
        if (!checks.has(id)) checks.set(id, at);
        lastChecks.set(id, at);
        calls.marked.push(id);
      }
      return {};
    },
    setBackoff: async (until) => { state.backoff.push(until); checkpoint = { ...checkpoint, backoff_until: until }; return {}; },
    saveScan: async (scan) => { state.scan.push(scan); checkpoint = { ...checkpoint, ...scan }; return {}; },
    saveRecheckAt: async (at) => { state.rechecks = [...(state.rechecks || []), at]; checkpoint = { ...checkpoint, last_recheck_at: at }; return {}; },
    saveErpAnswers: async (rows) => {
      state.answers = [...(state.answers || []), ...rows];
      for (const row of rows) {
        const f = faxes.get(row.fax_id);
        if (f) Object.assign(f, { erp_match: row.erp_match, erp_doc_kind: row.erp_doc_kind, erp_staff_empty: row.erp_staff_empty, erp_answered_at: now });
      }
      return {};
    },
  };
  return { deps, calls, faxes, checks, lastChecks, state, get checkpoint() { return checkpoint; } };
}

const matched = (id, extra = {}) => ({ mps_doc_id: id, match: "matched", staff_name: "안재훈", victim_name: "박영남", doc_kind: "소견서", updated_at: "2026-12-30T00:30:00Z", ...extra });

describe("결과 동기화", () => {
  it("체크포인트가 없으면 지금 시각만 남기고 ERP 를 부르지 않는다", async () => {
    const h = harness({ checkpoint: null });
    const r = await syncStaffKeywords(h.deps);
    assert.equal(r.skipped, "checkpoint_started");
    assert.equal(h.calls.urls.length, 0);
    assert.equal(h.calls.checkpoint[0].cutoff, WED);
  });

  it("채울 빈 칸이 없으면 ERP 를 부르지 않는다", async () => {
    const h = harness({ faxes: [{ id: "a", keyword: "김민수", title: "박영남 소견서", received_at: "2026-12-30T00:10:00Z" }] });
    const r = await syncStaffKeywords(h.deps);
    assert.equal(r.skipped, "no_candidates");
    assert.equal(h.calls.urls.length, 0);
    assert.equal(h.calls.unlock, 1);
  });

  it("저장된 since 로 한 번만 부르고, 새 팩스의 빈 칸만 채운다", async () => {
    const h = harness({
      faxes: [
        { id: "old", received_at: "2026-12-29T00:00:00Z" },
        { id: "b", received_at: "2026-12-30T00:20:00Z" },
        { id: "a", received_at: "2026-12-30T00:10:00Z" },
        { id: "manual", keyword: "김민수", title: "직접 쓴 문서명", received_at: "2026-12-30T00:15:00Z" },
      ],
      items: [matched("a"), matched("b"), matched("manual"), matched("old")],
    });
    const r = await syncStaffKeywords(h.deps);
    assert.equal(h.calls.urls.length, 1);
    assert.match(h.calls.urls[0], /since=2026-12-30T00%3A00%3A00.000Z&limit=15$/);
    assert.equal(r.updated, 2);
    assert.deepEqual(h.calls.keywords.map((k) => k.id).sort(), ["a", "b"]);
    assert.equal(h.faxes.get("manual").keyword, "김민수");
    assert.equal(h.faxes.get("manual").title, "직접 쓴 문서명");
    assert.equal(h.faxes.get("old").keyword, "");
  });

  it("휴지통 팩스는 대상에서 빼고 채우지도 배우지도 않는다", async () => {
    const h = harness({
      faxes: [
        { id: "t", folder: "trash", received_at: "2026-12-30T00:05:00Z" },
        { id: "tl", folder: "trash", title: "박영남 소견서(발)", keyword: "안재훈", received_at: "2026-12-30T00:06:00Z" },
        { id: "a", received_at: "2026-12-30T00:10:00Z" },
      ],
      items: [matched("t"), matched("tl"), matched("a")],
    });
    await syncStaffKeywords(h.deps);
    assert.equal(h.faxes.get("t").keyword, "");
    assert.equal(h.faxes.get("t").title, "");
    assert.deepEqual(h.calls.learned, []);
    assert.equal(h.faxes.get("a").keyword, "안재훈");
    assert.match(h.calls.urls[0], /since=2026-12-30T00%3A00%3A00.000Z/);
  });

  it("보관함(archive) 팩스는 휴지통이 아니므로 채운다", async () => {
    const h = harness({ faxes: [{ id: "ar", folder: "archive", received_at: "2026-12-30T00:10:00Z" }], items: [matched("ar")] });
    await syncStaffKeywords(h.deps);
    assert.equal(h.faxes.get("ar").keyword, "안재훈");
  });

  it("표기 학습은 cutoff 이후 문서만 한다", async () => {
    const h = harness({
      faxes: [
        { id: "before", keyword: "안재훈", title: "박영남 예전표기", received_at: "2026-12-29T00:00:00Z" },
        { id: "after", keyword: "안재훈", title: "박영남 소견서(발)", received_at: "2026-12-30T00:05:00Z" },
        { id: "fill", received_at: "2026-12-30T00:10:00Z" },
      ],
      items: [matched("before"), matched("after"), matched("fill")],
    });
    await syncStaffKeywords(h.deps);
    assert.deepEqual(h.calls.learned, ["after"]);
    assert.deepEqual(h.calls.patterns, [["소견서", "소견서(발)"]]);
    assert.equal(h.faxes.get("fill").title, "박영남 소견서(발)");
  });

  it("ERP 결과의 팩스가 MPS 에 없으면(완전 삭제) 건너뛰고 계속 진행한다", async () => {
    const h = harness({
      faxes: [{ id: "a", received_at: "2026-12-30T00:10:00Z" }],
      items: [matched("gone"), matched("a")],
    });
    const r = await syncStaffKeywords(h.deps);
    assert.equal(r.missing, 1);
    assert.equal(h.faxes.get("a").keyword, "안재훈");
    assert.equal(h.calls.checkpoint.length, 1);
    assert.equal(r.held, undefined);
  });

  it("저장이 실패하면 경고를 남기고 체크포인트를 옮기지 않는다", async () => {
    const h = harness({
      faxes: [{ id: "a", received_at: "2026-12-30T00:10:00Z" }],
      items: [matched("a")],
      failKeyword: "a",
    });
    const r = await syncStaffKeywords(h.deps);
    assert.equal(r.save_errors, 1);
    assert.equal(r.updated, 0);
    assert.equal(h.calls.checkpoint.length, 0);
    assert.equal(h.calls.warns.filter((w) => w.warn === "save_failed").length, 1);
    assert.equal(h.checks.has("a"), false);
  });

  it("ERP 가 오류를 내면 경고 한 줄만 남기고 체크포인트를 옮기지 않는다", async () => {
    const h = harness({ faxes: [{ id: "a", received_at: "2026-12-30T00:10:00Z" }], erpStatus: 500 });
    const r = await syncStaffKeywords(h.deps);
    assert.equal(r.skipped, "http_500");
    assert.equal(h.calls.warns.length, 1);
    assert.equal(h.calls.checkpoint.length, 0);
    assert.equal(h.faxes.get("a").keyword, "");
  });

  it("ERP 가 느려 타임아웃이 나면 그 회차만 건너뛴다", async () => {
    const err = new Error("timed out");
    err.name = "TimeoutError";
    const h = harness({ faxes: [{ id: "a", received_at: "2026-12-30T00:10:00Z" }], erpThrow: err });
    const r = await syncStaffKeywords(h.deps);
    assert.equal(r.skipped, "erp_timeout");
    assert.equal(h.calls.warns.length, 1);
    assert.equal(h.calls.checkpoint.length, 0);
    assert.equal(h.checks.size, 0);
  });

  it("앞 실행이 돌고 있으면 이번 회차는 건너뛴다", async () => {
    const h = harness({ faxes: [{ id: "a", received_at: "2026-12-30T00:10:00Z" }], items: [matched("a")], locked: true });
    const r = await syncStaffKeywords(h.deps);
    assert.equal(r.skipped, "locked");
    assert.equal(h.calls.urls.length, 0);
    assert.equal(h.calls.unlock, 0);
  });

  it("주말(KST)에는 잠금도 잡지 않고 끝낸다", async () => {
    // 2027-01-02 토요일 10:00 KST
    const h = harness({ now: "2027-01-02T01:00:00Z", faxes: [{ id: "a", received_at: "2026-12-30T00:10:00Z" }] });
    const r = await syncStaffKeywords(h.deps);
    assert.equal(r.skipped, "weekend");
    assert.equal(h.calls.lock, 0);
  });

  it("공휴일(KST)에는 잠금도 잡지 않고 끝낸다", async () => {
    // 2027-01-01 금요일
    const h = harness({ now: "2027-01-01T01:00:00Z", holidays: ["2027-01-01"], faxes: [{ id: "a", received_at: "2026-12-30T00:10:00Z" }] });
    const r = await syncStaffKeywords(h.deps);
    assert.equal(r.skipped, "holiday");
    assert.equal(h.calls.lock, 0);
    assert.equal(h.calls.urls.length, 0);
  });

  it("KST 날짜로 공휴일을 판단한다", () => {
    // UTC 12-31 16:00 = KST 01-01 01:00
    assert.deepEqual(kstDay(Date.parse("2026-12-31T16:00:00Z")), { day: "2027-01-01", weekday: 5 });
  });

  it("결과가 아직 없는 팩스는 처음 조회 시각을 남기고 다음 실행에서 다시 본다", async () => {
    const h = harness({ faxes: [{ id: "a", received_at: "2026-12-30T00:10:00Z" }], items: [] });
    await syncStaffKeywords(h.deps);
    assert.equal(h.checks.get("a"), WED);
  });

  it("처음 조회 뒤 24시간이 지난 팩스는 대상에서 빠지고, 조회 시작은 저장된 since 다", async () => {
    const h = harness({
      faxes: [
        { id: "stuck", received_at: "2026-12-30T00:05:00Z" },
        { id: "b", received_at: "2026-12-30T00:40:00Z" },
      ],
      checks: { stuck: "2026-12-29T00:30:00Z" },
      items: [matched("b")],
    });
    const r = await syncStaffKeywords(h.deps);
    assert.equal(r.expired, 1);
    assert.match(h.calls.urls[0], /since=2026-12-30T00%3A00%3A00.000Z/);
    assert.equal(h.faxes.get("b").keyword, "안재훈");
  });

  it("결과가 50건으로 꽉 차도 후보가 50건 이하이면 한 번만 부르고, 다음 실행에서 다음 쪽을 이어서 본다", async () => {
    const full = Array.from({ length: 50 }, (_, i) => matched("x" + i));
    const h = harness({
      faxes: [{ id: "late", received_at: "2026-12-30T00:10:00Z" }],
      pages: [
        { items: full, next_since: "2026-12-30T00:20:00Z" },
        { items: [matched("late")], next_since: "2026-12-30T00:30:00Z" },
      ],
    });
    const r1 = await syncStaffKeywords(h.deps);
    assert.equal(h.calls.urls.length, 1);
    assert.equal(r1.partial, true);
    // 증분 조회는 scan_cursor 대신 since 를 next_since 로 옮겨 다음 쪽을 이어 본다.
    assert.equal(h.checkpoint.since, "2026-12-30T00:20:00.000Z");
    assert.equal(h.checkpoint.scan_cursor, null);
    assert.equal(h.checks.has("late"), false);
    await syncStaffKeywords(h.deps);
    assert.equal(h.calls.urls.length, 2);
    assert.match(h.calls.urls[1], /since=2026-12-30T00%3A20%3A00/);
    assert.equal(h.faxes.get("late").keyword, "안재훈");
  });
});

describe("ERP since 한도와 긴 연휴", () => {
  it("설 연휴 뒤 첫 근무일: 한도가 2일이면 볼 수 있는 구간부터 보고, 한도 밖 팩스는 조회한 것으로 치지 않는다", async () => {
    // 2027-02-05(금) 19:00 KST 에 받은 팩스. 다음 근무일은 2027-02-10(수) 09:00 KST.
    const h = harness({
      now: "2027-02-10T00:00:00Z",
      checkpoint: { since: "2027-02-05T00:00:00Z", cutoff: "2027-02-01T00:00:00Z", erp_lookback_days: 2 },
      faxes: [
        { id: "fri", received_at: "2027-02-05T10:00:00Z" },
        { id: "tue", received_at: "2027-02-09T02:00:00Z" },
      ],
      items: [matched("tue")],
    });
    const r = await syncStaffKeywords(h.deps);
    // 저장된 since 가 한도보다 오래되면 볼 수 있는 구간(한도)부터 본다.
    assert.match(h.calls.urls[0], /since=2027-02-08T01%3A00%3A00.000Z/);
    assert.equal(r.beyond_lookback, 1);
    assert.equal(h.faxes.get("tue").keyword, "안재훈");
    assert.equal(h.checks.has("fri"), false);
    assert.equal(h.faxes.get("fri").keyword, "");
  });

  it("한도가 7일이면 설 연휴 뒤에도 금요일 팩스부터 한 번에 조회한다", async () => {
    const h = harness({
      now: "2027-02-10T00:00:00Z",
      checkpoint: { since: "2027-02-05T00:00:00Z", cutoff: "2027-02-01T00:00:00Z", erp_lookback_days: 7 },
      faxes: [{ id: "fri", received_at: "2027-02-05T10:00:00Z" }],
      items: [matched("fri")],
    });
    const r = await syncStaffKeywords(h.deps);
    assert.equal(h.calls.urls.length, 1);
    assert.match(h.calls.urls[0], /since=2027-02-05T00%3A00%3A00.000Z/);
    assert.equal(r.beyond_lookback, 0);
    assert.equal(h.faxes.get("fri").keyword, "안재훈");
  });

  it("추석 연휴(화~목) 뒤에도 7일 한도면 연휴 전 팩스를 조회한다", async () => {
    // 2027-09-13(월) 18:30 KST 팩스, 다음 근무일 2027-09-17(금) 09:00 KST
    const h = harness({
      now: "2027-09-17T00:00:00Z",
      checkpoint: { since: "2027-09-13T00:00:00Z", cutoff: "2027-09-01T00:00:00Z", erp_lookback_days: 7 },
      faxes: [{ id: "mon", received_at: "2027-09-13T09:30:00Z" }],
      items: [matched("mon")],
    });
    await syncStaffKeywords(h.deps);
    assert.match(h.calls.urls[0], /since=2027-09-13T00%3A00%3A00.000Z/);
    assert.equal(h.faxes.get("mon").keyword, "안재훈");
  });

  it("주말을 넘긴 금요일 저녁 팩스는 처음 조회 시각이 월요일이라 24시간 규칙으로 빠지지 않는다", async () => {
    // 금요일 2027-01-08 18:30 KST 수신, 월요일 2027-01-11 09:00 KST 첫 실행
    const h = harness({
      now: "2027-01-11T00:00:00Z",
      checkpoint: { since: "2027-01-08T00:00:00Z", cutoff: "2027-01-01T00:00:00Z", erp_lookback_days: 7 },
      faxes: [{ id: "fri", received_at: "2027-01-08T09:30:00Z" }],
      items: [],
    });
    await syncStaffKeywords(h.deps);
    assert.equal(h.calls.urls.length, 1);
    assert.equal(h.checks.get("fri"), "2027-01-11T00:00:00.000Z");
  });
});

describe("ERP 호출 줄이기", () => {
  const oldBlank = { id: "old", received_at: "2026-12-30T00:05:00Z", first: "2026-12-30T00:50:00Z" };

  it("결과가 없던 후보만 있어도 증분 조회는 저장된 since 로 한 번 한다", async () => {
    const h = harness({
      faxes: [{ id: "old", received_at: oldBlank.received_at }],
      checks: { old: "2026-12-30T00:50:00Z" },
      lastChecks: { old: "2026-12-30T00:50:00Z" },
      items: [],
    });
    const r = await syncStaffKeywords(h.deps);
    assert.equal(h.calls.urls.length, 1);
    assert.match(h.calls.urls[0], /since=2026-12-30T00%3A00%3A00.000Z/);
  });

  it("마지막 확인 뒤 15분이 지나면 다시 한 번 확인한다", async () => {
    const h = harness({
      faxes: [{ id: "old", received_at: oldBlank.received_at }],
      checks: { old: "2026-12-30T00:40:00Z" },
      lastChecks: { old: "2026-12-30T00:45:00Z" },
      items: [],
    });
    await syncStaffKeywords(h.deps);
    assert.equal(h.calls.urls.length, 1);
    assert.equal(h.lastChecks.get("old"), WED);
    assert.equal(h.checks.get("old"), "2026-12-30T00:40:00Z");
  });

  it("새 후보가 있어도 since 는 저장된 since 이고, 오래된 빈 건에 묶이지 않는다", async () => {
    const h = harness({
      faxes: [
        { id: "old", received_at: "2026-12-30T00:05:00Z" },
        { id: "fresh", received_at: "2026-12-30T00:55:00Z" },
      ],
      checks: { old: "2026-12-30T00:58:00Z" },
      lastChecks: { old: "2026-12-30T00:58:00Z" },
      items: [matched("fresh")],
    });
    await syncStaffKeywords(h.deps);
    assert.equal(h.calls.urls.length, 1);
    assert.match(h.calls.urls[0], /since=2026-12-30T00%3A00%3A00.000Z/);
    assert.equal(h.faxes.get("fresh").keyword, "안재훈");
  });

  it("ERP 타임아웃이 나면 9분 쉬는 시각을 남기고, 그동안 ERP 를 부르지 않는다", async () => {
    const err = new Error("timed out");
    err.name = "TimeoutError";
    const h = harness({ faxes: [{ id: "a", received_at: "2026-12-30T00:10:00Z" }], erpThrow: err });
    const r = await syncStaffKeywords(h.deps);
    assert.equal(r.skipped, "erp_timeout");
    assert.deepEqual(h.state.backoff, ["2026-12-30T01:09:00.000Z"]);
    const r2 = await syncStaffKeywords(h.deps);
    assert.equal(r2.skipped, "backoff");
    assert.equal(h.calls.urls.length, 1);
  });

  it("ERP 오류 응답도 쉬는 시각을 남긴다", async () => {
    const h = harness({ faxes: [{ id: "a", received_at: "2026-12-30T00:10:00Z" }], erpStatus: 503 });
    await syncStaffKeywords(h.deps);
    assert.equal(h.state.backoff.length, 1);
  });

  it("쉬는 시각이 지났으면 다시 부른다", async () => {
    const h = harness({
      checkpoint: { since: WED, cutoff: "2026-12-30T00:00:00.000Z", erp_lookback_days: 7, backoff_until: "2026-12-30T00:59:00Z" },
      faxes: [{ id: "a", received_at: "2026-12-30T00:10:00Z" }],
      items: [matched("a")],
    });
    await syncStaffKeywords(h.deps);
    assert.equal(h.calls.urls.length, 1);
    assert.equal(h.faxes.get("a").keyword, "안재훈");
  });

  it("한 번도 조회하지 않은 후보가 50건을 넘으면 한 실행에 최대 3번까지 부른다", async () => {
    const faxes = Array.from({ length: 51 }, (_, i) => ({ id: "n" + i, received_at: "2026-12-30T00:10:00Z" }));
    const full = Array.from({ length: 50 }, (_, i) => matched("x" + i));
    const h = harness({
      faxes,
      pages: [
        { items: full, next_since: "2026-12-30T00:20:00Z" },
        { items: full, next_since: "2026-12-30T00:30:00Z" },
        { items: full, next_since: "2026-12-30T00:40:00Z" },
        { items: full, next_since: "2026-12-30T00:50:00Z" },
      ],
    });
    await syncStaffKeywords(h.deps);
    assert.equal(h.calls.urls.length, 3);
  });

  it("후보가 아닌 결과 때문에 쪽이 꽉 차도 후보 50건 이하이면 다음 쪽을 읽지 않는다", async () => {
    const full = Array.from({ length: 50 }, (_, i) => matched("x" + i));
    const h = harness({
      faxes: [
        { id: "a", received_at: "2026-12-30T00:10:00Z" },
        { id: "b", received_at: "2026-12-30T00:11:00Z" },
      ],
      pages: [{ items: full, next_since: "2026-12-30T00:20:00Z" }],
    });
    await syncStaffKeywords(h.deps);
    assert.equal(h.calls.urls.length, 1);
  });
});

describe("재해자 없는 문서 제외와 since 전진", () => {
  const info = (id, extra = {}) => ({ mps_doc_id: id, match: "info", staff_name: "", victim_name: "", doc_kind: "개인정보 없는 안내문", updated_at: "2026-12-30T00:30:00Z", ...extra });

  it("FAX수신알림 제목은 반복 확인에서 빠지고, 오래된 수신 시각이 since 를 끌어내리지 않는다", async () => {
    const h = harness({
      checkpoint: { since: "2026-12-30T00:50:00.000Z", cutoff: "2026-12-30T00:00:00.000Z", erp_lookback_days: 7 },
      faxes: [
        { id: "notice", title: "FAX수신알림(발)", received_at: "2026-12-30T00:05:00Z" },
        { id: "fresh", received_at: "2026-12-30T00:55:00Z" },
      ],
      checks: { notice: "2026-12-30T00:10:00Z" },
      lastChecks: { notice: "2026-12-30T00:10:00Z" },
      items: [matched("fresh")],
      next_since: "2026-12-30T00:58:00Z",
    });
    const r = await syncStaffKeywords(h.deps);
    assert.equal(r.excluded, 1);
    assert.equal(h.calls.urls.length, 1);
    assert.match(h.calls.urls[0], /since=2026-12-30T00%3A50%3A00.000Z/);
    assert.equal(h.faxes.get("fresh").keyword, "안재훈");
    assert.equal(h.checkpoint.since, "2026-12-30T00:58:00.000Z");
  });

  it("ERP 가 미연결(info)로 답한 뒤 2시간이 지나면 반복 확인에서 빠진다", async () => {
    const h = harness({
      checkpoint: { since: "2026-12-30T00:50:00.000Z", cutoff: "2026-12-30T00:00:00.000Z", erp_lookback_days: 7, last_recheck_at: "2026-12-30T00:55:00Z" },
      faxes: [{ id: "m", title: "마이데이터 제공 요구서", received_at: "2026-12-30T00:01:00Z", erp_match: "info", erp_doc_kind: "기타", erp_staff_empty: true }],
      checks: { m: "2026-12-29T10:45:00Z" },
      lastChecks: { m: "2026-12-30T00:40:00Z" },
      items: [],
    });
    const r = await syncStaffKeywords(h.deps);
    assert.equal(r.excluded, 1);
    assert.equal(h.calls.urls.length, 1);
    assert.equal(r.mode, "incremental");
    assert.match(h.calls.urls[0], /since=2026-12-30T00%3A50%3A00.000Z/);
  });

  it("미연결 답이라도 첫 확인 뒤 2시간 안이면 아직 대상이다", async () => {
    const h = harness({
      checkpoint: { since: "2026-12-30T00:50:00.000Z", cutoff: "2026-12-30T00:00:00.000Z", erp_lookback_days: 7, last_recheck_at: "2026-12-30T00:55:00Z" },
      faxes: [{ id: "u", received_at: "2026-12-30T00:05:00Z", erp_match: "unclassified", erp_staff_empty: true }],
      checks: { u: "2026-12-30T00:10:00Z" },
      lastChecks: { u: "2026-12-30T00:40:00Z" },
      items: [],
    });
    const r = await syncStaffKeywords(h.deps);
    assert.equal(r.excluded, 0);
    assert.equal(r.candidates, 1);
  });

  it("matched 인데 담당자가 빈 답도 2시간 뒤에는 빠진다", async () => {
    const h = harness({
      checkpoint: { since: "2026-12-30T00:50:00.000Z", cutoff: "2026-12-30T00:00:00.000Z", erp_lookback_days: 7 },
      faxes: [{ id: "s", received_at: "2026-12-30T00:01:00Z", erp_match: "matched", erp_staff_empty: true }],
      checks: { s: "2026-12-29T10:00:00Z" },
      lastChecks: { s: "2026-12-29T10:00:00Z" },
      items: [],
    });
    const r = await syncStaffKeywords(h.deps);
    assert.equal(r.excluded, 1);
  });

  it("결과에서 뺀 팩스도 나중에 ERP 결과가 matched 로 다시 나오면 빈 칸만 채운다", async () => {
    const h = harness({
      checkpoint: { since: "2026-12-30T00:50:00.000Z", cutoff: "2026-12-30T00:00:00.000Z", erp_lookback_days: 7 },
      faxes: [
        { id: "linked", received_at: "2026-12-30T00:01:00Z", erp_match: "unclassified", erp_staff_empty: true },
        { id: "staff", keyword: "직원이 씀", received_at: "2026-12-30T00:02:00Z", erp_match: "unclassified", erp_staff_empty: true },
      ],
      checks: { linked: "2026-12-29T10:00:00Z", staff: "2026-12-29T10:00:00Z" },
      items: [matched("linked"), matched("staff")],
      next_since: "2026-12-30T00:59:00Z",
    });
    await syncStaffKeywords(h.deps);
    assert.equal(h.faxes.get("linked").keyword, "안재훈");
    assert.equal(h.faxes.get("staff").keyword, "직원이 씀");
  });

  it("결과가 비어 있는 후보는 ERP 답을 저장한다", async () => {
    const h = harness({
      checkpoint: { since: "2026-12-30T00:00:00.000Z", cutoff: "2026-12-30T00:00:00.000Z", erp_lookback_days: 7 },
      faxes: [{ id: "n", received_at: "2026-12-30T00:10:00Z" }],
      items: [info("n")],
    });
    await syncStaffKeywords(h.deps);
    assert.deepEqual(h.state.answers, [{ fax_id: "n", erp_match: "info", erp_doc_kind: "개인정보 없는 안내문", erp_staff_empty: true }]);
  });

  it("확인했지만 아직 빈 후보는 한 시간에 한 번만 뒤로 돌아가 본다", async () => {
    const h = harness({
      checkpoint: { since: "2026-12-30T00:50:00.000Z", cutoff: "2026-12-30T00:00:00.000Z", erp_lookback_days: 7 },
      faxes: [{ id: "p", received_at: "2026-12-30T00:20:00Z", erp_match: "matched", erp_staff_empty: false }],
      checks: { p: "2026-12-30T00:25:00Z" },
      lastChecks: { p: "2026-12-30T00:30:00Z" },
      items: [],
    });
    const r = await syncStaffKeywords(h.deps);
    assert.equal(r.mode, "recheck");
    assert.match(h.calls.urls[0], /since=2026-12-30T00%3A10%3A00.000Z/);
    assert.equal(h.checkpoint.since, "2026-12-30T00:50:00.000Z");
    const r2 = await syncStaffKeywords(h.deps);
    assert.equal(r2.mode, "incremental");
    assert.match(h.calls.urls[1], /since=2026-12-30T00%3A50%3A00.000Z/);
  });

  it("since 보다 먼저 받은 새 팩스가 아직 확인되지 않았으면 한 번 뒤로 돌아가 본다", async () => {
    const h = harness({
      checkpoint: { since: "2026-12-30T00:50:00.000Z", cutoff: "2026-12-30T00:00:00.000Z", erp_lookback_days: 7 },
      faxes: [{ id: "missed", received_at: "2026-12-30T00:30:00Z" }],
      items: [matched("missed")],
    });
    const r = await syncStaffKeywords(h.deps);
    assert.equal(r.mode, "recheck");
    assert.equal(h.calls.urls.length, 1);
    assert.equal(h.faxes.get("missed").keyword, "안재훈");
  });

  it("결과가 없으면 since 를 지금 시각으로 옮기지 않는다", async () => {
    const h = harness({
      checkpoint: { since: "2026-12-30T00:50:00.000Z", cutoff: "2026-12-30T00:00:00.000Z", erp_lookback_days: 7 },
      faxes: [{ id: "a", received_at: "2026-12-30T00:55:00Z" }],
      items: [],
      next_since: "2026-12-30T00:50:00Z",
    });
    await syncStaffKeywords(h.deps);
    assert.equal(h.checkpoint.since, "2026-12-30T00:50:00.000Z");
  });
});

describe("재확인 범위와 ERP 요청 limit", () => {
  // 2026-12-31 목요일 11:30 KST
  const NOW = "2026-12-31T02:30:00.000Z";
  const sinceOf = (url) => decodeURIComponent(new URL(url).searchParams.get("since"));
  const limitOf = (url) => new URL(url).searchParams.get("limit");

  it("가장 오래된 빈 건이 12/30 15:22 이어도 재확인 since 는 6시간 이내다", async () => {
    const h = harness({
      now: NOW,
      checkpoint: { since: "2026-12-31T02:20:03.676Z", cutoff: "2026-12-29T15:00:00.000Z", erp_lookback_days: 7 },
      faxes: [
        { id: "mydata", title: "마이데이터 제공 요구서", received_at: "2026-12-30T06:22:07Z" },
        { id: "today", title: "김재삼 소견서(발송)", received_at: "2026-12-31T00:45:44Z" },
      ],
      checks: { mydata: "2026-12-30T10:45:49Z", today: "2026-12-31T00:44:00Z" },
      lastChecks: { mydata: "2026-12-31T01:00:43Z", today: "2026-12-31T01:05:00Z" },
      items: [],
    });
    const r = await syncStaffKeywords(h.deps);
    assert.equal(h.calls.urls.length, 1);
    assert.equal(limitOf(h.calls.urls[0]), "15");
    const since = Date.parse(sinceOf(h.calls.urls[0]));
    assert.ok(since >= Date.parse(NOW) - 6 * 60 * 60 * 1000, sinceOf(h.calls.urls[0]));
    // 오늘 09:45 건은 6시간 안이라 그 10분 전부터 본다.
    assert.equal(r.mode, "recheck");
    assert.equal(since, Date.parse("2026-12-31T00:35:44Z"));
  });

  it("6시간보다 오래된 빈 건만 있으면 뒤로 가지 않고 저장된 since 로 증분 조회한다", async () => {
    const h = harness({
      now: NOW,
      checkpoint: { since: "2026-12-31T02:20:03.676Z", cutoff: "2026-12-29T15:00:00.000Z", erp_lookback_days: 7 },
      faxes: [{ id: "mydata", title: "마이데이터 제공 요구서", received_at: "2026-12-30T06:22:07Z" }],
      checks: { mydata: "2026-12-30T10:45:49Z" },
      lastChecks: { mydata: "2026-12-31T01:00:43Z" },
      items: [],
    });
    const r = await syncStaffKeywords(h.deps);
    assert.equal(r.mode, "incremental");
    assert.equal(h.calls.urls.length, 1);
    assert.equal(Date.parse(sinceOf(h.calls.urls[0])), Date.parse("2026-12-31T02:20:03.676Z"));
    assert.equal(limitOf(h.calls.urls[0]), "15");
  });

  it("ERP 요청 limit 은 15이다", async () => {
    const h = harness({
      now: NOW,
      checkpoint: { since: "2026-12-31T02:20:03.676Z", cutoff: "2026-12-29T15:00:00.000Z", erp_lookback_days: 7 },
      faxes: [{ id: "fresh", received_at: "2026-12-31T02:25:00Z" }],
      items: [matched("fresh")],
    });
    await syncStaffKeywords(h.deps);
    assert.equal(h.calls.urls.length, 1);
    assert.equal(limitOf(h.calls.urls[0]), "15");
  });

  it("재확인이 타임아웃이면 그 시작 위치를 남기고, 다음 호출은 limit 8로 같은 위치부터 본다", async () => {
    const err = new Error("timed out");
    err.name = "TimeoutError";
    const h = harness({
      now: NOW,
      checkpoint: { since: "2026-12-31T02:20:03.676Z", cutoff: "2026-12-29T15:00:00.000Z", erp_lookback_days: 7 },
      faxes: [
        { id: "mydata", title: "마이데이터 제공 요구서", received_at: "2026-12-30T06:22:07Z" },
        { id: "today", received_at: "2026-12-31T00:45:44Z" },
      ],
      checks: { mydata: "2026-12-30T10:45:49Z", today: "2026-12-31T00:44:00Z" },
      lastChecks: { mydata: "2026-12-31T01:00:43Z", today: "2026-12-31T01:05:00Z" },
      erpThrow: err,
    });
    const r = await syncStaffKeywords(h.deps);
    assert.equal(r.skipped, "erp_timeout");
    assert.equal(h.checkpoint.scan_mode, "erp_error");
    assert.equal(Date.parse(h.checkpoint.scan_cursor), Date.parse("2026-12-31T00:35:44Z"));
    assert.deepEqual(h.state.backoff, ["2026-12-31T02:39:00.000Z"]);

    h.deps.getResults = async (url) => {
      h.calls.urls.push(url);
      return { ok: true, status: 200, body: { items: [], next_since: "2026-12-31T00:35:44Z" } };
    };
    h.deps.nowMs = () => Date.parse("2026-12-31T02:40:00.000Z");
    await syncStaffKeywords(h.deps);
    assert.equal(h.calls.urls.length, 2);
    assert.equal(limitOf(h.calls.urls[1]), "8");
    assert.equal(Date.parse(sinceOf(h.calls.urls[1])), Date.parse("2026-12-31T00:35:44Z"));
  });

  it("첫 확인부터 24시간이 지난 빈 건은 ERP 답이 없어도 대상에서 빠진다", async () => {
    const h = harness({
      now: "2026-12-31T11:00:00.000Z",
      checkpoint: { since: "2026-12-31T10:50:00.000Z", cutoff: "2026-12-29T15:00:00.000Z", erp_lookback_days: 7 },
      faxes: [{ id: "mydata", title: "마이데이터 제공 요구서", received_at: "2026-12-30T06:22:07Z" }],
      checks: { mydata: "2026-12-30T10:45:49Z" },
      lastChecks: { mydata: "2026-12-31T01:00:43Z" },
      items: [],
    });
    const r = await syncStaffKeywords(h.deps);
    assert.equal(r.expired, 1);
    assert.equal(r.candidates, 0);
  });
});
