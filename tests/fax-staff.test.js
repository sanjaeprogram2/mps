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
} from "../supabase/functions/_shared/fax-staff.js";

const SECRET = "test-secret";

describe("ERP 결과 조회 서명", () => {
  it("서명 대상은 since 와 limit 쿼리스트링이다", async () => {
    const since = "2026-12-30T08:00:00.000Z";
    const query = resultsQuery(since, 200);
    assert.equal(query, "since=2026-12-30T08:00:00.000Z&limit=200");
    const signed = await signResultsQuery(SECRET, 1800000000, since, 200);
    const expected = await signRawBody(SECRET, 1800000000, new TextEncoder().encode(query));
    assert.equal(signed.signature, expected);
    assert.match(signed.signature, /^t=1800000000,v1=[0-9a-f]{64}$/);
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
    assert.equal(keywordPatch({ keyword: "안재훈" }, "안재훈"), null);
  });
});

describe("문서명", () => {
  it("대표 규칙 종류는 ERP 제안 제목을 그대로 쓴다", () => {
    assert.equal(buildFaxTitle({ doc_kind: "자격이력", title_suggestion: "김관재 고용보험", victim_name: "김관재" }, "시흥지사", []), "김관재 고용보험");
    assert.equal(buildFaxTitle({ doc_kind: "일용근로", title_suggestion: "김관재 일용근로노무제공내역", victim_name: "김관재" }, "시흥지사", []), "김관재 일용근로노무제공내역");
    assert.equal(buildFaxTitle({ doc_kind: "특진요구서", title_suggestion: "권태준 COPD 특진 안산병원", victim_name: "권태준" }, "시흥지사", []), "권태준 COPD 특진 안산병원");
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

describe("결과 동기화", () => {
  it("체크포인트가 없으면 지금 시각만 남기고 예전 결과를 가져오지 않는다", async () => {
    let saved = "";
    let fetched = 0;
    const result = await syncStaffKeywords({
      secret: SECRET,
      intakeUrl: "https://erp.example/api/intake/v1/fax",
      nowMs: () => Date.parse("2026-12-30T09:00:00Z"),
      nowIso: () => "2026-12-30T09:00:00.000Z",
      getCheckpoint: async () => null,
      saveCheckpoint: async (row) => { saved = row.since; },
      getResults: async () => { fetched += 1; return { ok: true, status: 200, body: { items: [] } }; },
      getFax: async () => null,
      saveKeyword: async () => {},
    });
    assert.equal(result.skipped, "checkpoint_started");
    assert.equal(saved, "2026-12-30T09:00:00.000Z");
    assert.equal(fetched, 0);
  });

  it("창구가 404 이면 체크포인트를 옮기지 않는다", async () => {
    let saved = { since: "2026-12-30T08:00:00.000Z", cutoff: "2026-12-30T08:00:00.000Z" };
    const result = await syncStaffKeywords({
      secret: SECRET,
      intakeUrl: "https://erp.example/api/intake/v1/fax",
      nowMs: () => Date.parse("2026-12-30T09:00:00Z"),
      nowIso: () => "2026-12-30T09:00:00.000Z",
      getCheckpoint: async () => saved,
      saveCheckpoint: async (row) => { saved = row; },
      getResults: async () => ({ ok: false, status: 404, body: null }),
      getFax: async () => null,
      saveKeyword: async () => {},
    });
    assert.equal(result.skipped, "http_404");
    assert.equal(saved.since, "2026-12-30T08:00:00.000Z");
  });

  it("새 팩스만 담당자 이름으로 바꾸고 다음 체크포인트를 저장한다", async () => {
    const patches = [];
    let saved = { since: "2026-12-30T08:00:00.000Z", cutoff: "2026-12-30T08:00:00.000Z" };
    const result = await syncStaffKeywords({
      secret: SECRET,
      intakeUrl: "https://erp.example/api/intake/v1/fax",
      nowMs: () => Date.parse("2026-12-30T09:00:00Z"),
      nowIso: () => "2026-12-30T09:00:00.000Z",
      getCheckpoint: async () => saved,
      saveCheckpoint: async (row) => { saved = row; },
      getResults: async (url, signature) => {
        assert.match(url, /\/api\/intake\/v1\/fax\/results\?since=2026-12-30T08:00:00.000Z&limit=200$/);
        assert.match(signature, /^t=\d+,v1=[0-9a-f]{64}$/);
        return {
          ok: true,
          status: 200,
          body: {
            items: [
              { mps_doc_id: "old", match: "matched", staff_name: "안재훈", updated_at: "2026-12-30T08:10:00Z" },
              { mps_doc_id: "new", match: "matched", staff_name: "안재훈", updated_at: "2026-12-30T08:20:00Z" },
              { mps_doc_id: "manual", match: "matched", staff_name: "안재훈", updated_at: "2026-12-30T08:25:00Z" },
              { mps_doc_id: "skip", match: "unmatched", staff_name: "안재훈", updated_at: "2026-12-30T08:30:00Z" },
            ],
            next_since: "2026-12-30T08:30:00.000Z",
          },
        };
      },
      getFax: async (id) => {
        if (id === "old") return { id, keyword: "", received_at: "2026-12-29T00:00:00Z" };
        if (id === "new") return { id, keyword: "", received_at: "2026-12-30T08:15:00Z" };
        if (id === "manual") return { id, keyword: "김민수", received_at: "2026-12-30T08:16:00Z" };
        return null;
      },
      saveKeyword: async (id, patch) => { patches.push({ id, patch }); },
    });
    assert.equal(result.updated, 1);
    assert.deepEqual(patches, [{ id: "new", patch: { keyword: "안재훈" } }]);
    assert.equal(saved.since, "2026-12-30T08:30:00.000Z");
    assert.equal(saved.cutoff, "2026-12-30T08:00:00.000Z");
  });

  it("빈 문서명만 채우고 직원이 적은 문서명은 그대로 둔다", async () => {
    const titles = [];
    const patterns = [];
    const saved = { since: "2026-12-30T08:00:00.000Z", cutoff: "2026-12-30T08:00:00.000Z" };
    await syncStaffKeywords({
      secret: SECRET,
      intakeUrl: "https://erp.example/api/intake/v1/fax",
      nowMs: () => Date.parse("2026-12-30T09:00:00Z"),
      nowIso: () => "2026-12-30T09:00:00.000Z",
      getCheckpoint: async () => saved,
      saveCheckpoint: async () => {},
      getResults: async () => ({
        ok: true,
        status: 200,
        body: {
          items: [
            { mps_doc_id: "learn", match: "matched", staff_name: "김민수", victim_name: "박영남", doc_kind: "소견서", updated_at: "2026-12-30T08:10:00Z" },
            { mps_doc_id: "fill", match: "matched", staff_name: "김민수", victim_name: "박영남", doc_kind: "소견서", updated_at: "2026-12-30T08:20:00Z" },
            { mps_doc_id: "kept", match: "matched", staff_name: "김민수", victim_name: "박영남", doc_kind: "소견서", title_suggestion: "박영남 소견서", updated_at: "2026-12-30T08:30:00Z" },
          ],
          next_since: "2026-12-30T08:30:00.000Z",
        },
      }),
      getFax: async (id) => {
        if (id === "learn") return { id, client_id: "c1", keyword: "김민수", title: "박영남 소견서(발)", title_auto: false, received_at: "2026-12-30T08:05:00Z" };
        if (id === "fill") return { id, client_id: "c1", keyword: "", title: "", received_at: "2026-12-30T08:15:00Z" };
        if (id === "kept") return { id, client_id: "c1", keyword: "김민수", title: "박영남 소견서(발)", received_at: "2026-12-30T08:16:00Z" };
        return null;
      },
      getBranchName: async () => "시흥지사",
      loadPatterns: async () => patterns,
      savePattern: async () => {},
      markLearned: async () => {},
      saveKeyword: async () => {},
      saveTitle: async (id, patch) => { titles.push({ id, patch }); },
    });
    assert.deepEqual(titles, [{ id: "fill", patch: { title: "박영남 소견서(발)", title_auto: true } }]);
  });
});
