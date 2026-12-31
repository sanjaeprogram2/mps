import { describe, it } from "node:test";
import assert from "node:assert/strict";
import "../fax-list.js";

const F = globalThis.FaxList;

function fakeQuery() {
  const calls = [];
  const q = {
    calls,
    eq(col, val) { calls.push(["eq", col, val]); return q; },
    or(expr) { calls.push(["or", expr]); return q; },
    gte(col, val) { calls.push(["gte", col, val]); return q; },
    lte(col, val) { calls.push(["lte", col, val]); return q; },
  };
  return q;
}

describe("팩스 목록 페이지", () => {
  it("한 페이지는 50건이고 마지막 페이지가 가장 오래된 문서까지 닿는다", () => {
    assert.equal(F.FAX_PAGE, 50);
    assert.deepEqual(F.pageRange(0), { from: 0, to: 49 });
    assert.equal(F.lastPage(5765), 115);
    assert.deepEqual(F.pageRange(F.lastPage(5765)), { from: 5750, to: 5799 });
  });

  it("목록 칸에 file_data 가 없다", () => {
    assert.equal(F.FAX_COLS.includes("file_data"), false);
    assert.equal(F.FAX_COLS_MAIL.includes("file_data"), false);
    assert.match(F.BILL_COLS, /supply/);
    assert.equal(F.BILL_COLS.includes("*"), false);
  });
});

describe("팩스 목록 필터", () => {
  it("받은 문서·종류·검색·기간을 서버 조건으로 만든다", () => {
    const q = fakeQuery();
    F.applyFaxFilters(q, {
      clientId: "c1",
      folder: "inbox",
      kind: "scan",
      q: "산재 031",
      from: "2026-01-01",
      to: "2026-12-30",
    });
    assert.deepEqual(q.calls[0], ["eq", "client_id", "c1"]);
    assert.equal(q.calls.some((c) => c[0] === "or" && c[1].includes("folder.eq.inbox")), true);
    assert.equal(q.calls.some((c) => c[0] === "or" && c[1] === "kind.eq.scan"), true);
    const search = q.calls.find((c) => c[0] === "or" && c[1].includes("title.ilike"));
    assert.match(search[1], /keyword\.ilike\.%산재 031%/);
    assert.match(search[1], /from_number\.ilike\.%산재 031%/);
    assert.deepEqual(q.calls.find((c) => c[0] === "gte"), ["gte", "received_at", "2026-01-01T00:00:00+09:00"]);
    assert.deepEqual(q.calls.find((c) => c[0] === "lte"), ["lte", "received_at", "2026-12-30T23:59:59.999+09:00"]);
  });

  it("스캔은 팩스와 따로 구분한다", () => {
    assert.equal(F.faxKindKey({ kind: "scan" }), "scan");
    assert.equal(F.faxKindLabel("scan"), "스캔");
    assert.equal(F.faxKindKey({ kind: "fax" }), "fax");
  });
});

describe("담당자 검색", () => {
  it("부천 화면에서만 담당자 칸을 검색에 넣는다", () => {
    const off = fakeQuery();
    F.applyFaxFilters(off, { q: "박희빈" });
    const offSearch = off.calls.find((c) => c[0] === "or" && c[1].includes("title.ilike"));
    assert.equal(offSearch[1].includes("staff_name"), false);

    const on = fakeQuery();
    F.applyFaxFilters(on, { q: "박희빈", staffSearch: true });
    const onSearch = on.calls.find((c) => c[0] === "or" && c[1].includes("title.ilike"));
    assert.match(onSearch[1], /staff_name\.ilike\.%박희빈%/);
  });

  it("목록 칸에 staff_name 이 있고 file_data 는 없다", () => {
    assert.equal(F.FAX_COLS.includes("staff_name"), true);
    assert.equal(F.FAX_COLS.includes("file_data"), false);
  });
});
