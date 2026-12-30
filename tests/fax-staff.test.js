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
});
