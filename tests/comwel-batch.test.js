import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  fromHeaderOf,
  isComwelHeaderBlock,
  pickRoundRobinAccount,
  planHeaderBatch,
  planNewestBatch,
  rotateAccounts,
  shouldRecordSeen,
  shouldRunBacklog,
  shouldStopCapture,
} from "../supabase/functions/_shared/comwel-mail.js";

describe("헤더만으로 공단메일 구분", () => {
  it("From 헤더만 읽고 본문은 보지 않는다", () => {
    const headers = "From: Notice <notice@comwel.or.kr>\r\nSubject: hi\r\n";
    assert.equal(fromHeaderOf(headers), "Notice <notice@comwel.or.kr>");
    assert.equal(isComwelHeaderBlock(headers), true);
    assert.equal(isComwelHeaderBlock("From: fax@justicelabor.co.kr\r\nSubject: fax\r\n"), false);
  });
});

describe("한 번에 작은 묶음", () => {
  it("이미 본 UIDL은 건너뛰고 앞에서부터 한도만큼만 고른다", () => {
    const rows = [
      { num: "1", uidl: "a" },
      { num: "2", uidl: "b" },
      { num: "3", uidl: "c" },
      { num: "4", uidl: "d" },
    ];
    const batch = planHeaderBatch(rows, ["a"], 2);
    assert.deepEqual(batch.map((r) => r.uidl), ["b", "c"]);
  });

  it("새 메일은 아직 보지 않은 UIDL의 끝에서부터 고른다", () => {
    const rows = [
      { num: "1", uidl: "old" },
      { num: "2", uidl: "mid" },
      { num: "3", uidl: "seen-new" },
      { num: "4", uidl: "newer" },
      { num: "5", uidl: "newest" },
    ];
    const batch = planNewestBatch(rows, ["seen-new"], 2);
    assert.deepEqual(batch.map((r) => r.uidl), ["newest", "newer"]);
  });

  it("시간이나 본문 내려받기 한도에 닿으면 멈춘다", () => {
    assert.equal(shouldStopCapture({ startedAt: 0, nowMs: 12000, wallMs: 12000 }), true);
    assert.equal(shouldStopCapture({ startedAt: 0, nowMs: 1000, fullFetched: 2, fullLimit: 2 }), true);
    assert.equal(shouldStopCapture({ startedAt: 0, nowMs: 1000, fullFetched: 1, fullLimit: 2 }), false);
  });

  it("새 메일 확인은 모든 메일함을 돌고, 시작 위치만 분마다 바뀐다", () => {
    const accounts = [{ id: "a" }, { id: "b" }, { id: "c" }];
    assert.deepEqual(rotateAccounts(accounts, 0).map((a) => a.id), ["a", "b", "c"]);
    assert.deepEqual(rotateAccounts(accounts, 60000).map((a) => a.id), ["b", "c", "a"]);
    assert.deepEqual(rotateAccounts(accounts, 120000).map((a) => a.id), ["c", "a", "b"]);
  });

  it("오래된 메일 정리는 시간이 남을 때만 한다", () => {
    assert.equal(shouldRunBacklog({ startedAt: 0, nowMs: 1000, wallMs: 12000, reserveMs: 2500, fullFetched: 0 }), true);
    assert.equal(shouldRunBacklog({ startedAt: 0, nowMs: 10000, wallMs: 12000, reserveMs: 2500, fullFetched: 0 }), false);
    assert.equal(shouldRunBacklog({ startedAt: 0, nowMs: 1000, wallMs: 12000, reserveMs: 2500, fullFetched: 2, fullLimit: 2 }), false);
  });

  it("오래된 묶음은 메일함 하나를 돌아가며 고른다", () => {
    const accounts = [{ id: "a" }, { id: "b" }, { id: "c" }];
    assert.equal(pickRoundRobinAccount(accounts, 0).id, "a");
    assert.equal(pickRoundRobinAccount(accounts, 60000).id, "b");
    assert.equal(pickRoundRobinAccount(accounts, 120000).id, "c");
    assert.equal(pickRoundRobinAccount(accounts, 180000).id, "a");
  });
});

describe("seen 기록 유지", () => {
  it("공단메일 저장이 끝나기 전에는 봤음으로 남기지 않는다", () => {
    assert.equal(shouldRecordSeen({ isComwel: true, saved: false, attachmentsSaved: true }), false);
    assert.equal(shouldRecordSeen({ isComwel: true, saved: true, attachmentsSaved: true }), true);
  });
});
