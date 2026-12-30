import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  captureAuthResult,
  cronAuthorized,
  shouldRecordSeen,
} from "../supabase/functions/_shared/comwel-mail.js";

const migration = readFileSync(new URL("../supabase/migrations/20261230_comwel_kind.sql", import.meta.url), "utf8");

describe("제약 마이그레이션", () => {
  it("기존 fax, email 을 유지하고 comwel 을 추가한다", () => {
    assert.match(migration, /faxes_kind_chk/);
    assert.match(migration, /'fax'/);
    assert.match(migration, /'email'/);
    assert.match(migration, /'comwel'/);
    assert.match(migration, /kind in \('fax', 'email', 'comwel'\)/);
  });

  it("다시 실행해도 이미 comwel 이 있으면 제약을 건드리지 않는다", () => {
    assert.match(migration, /position\('comwel' in def\) = 0/);
    assert.match(migration, /if def is null then/);
    assert.match(migration, /drop constraint faxes_kind_chk/);
  });
});

describe("크론 비밀값 인증", () => {
  it("맞는 크론 비밀값이면 로그인 없이 통과한다", () => {
    assert.equal(cronAuthorized("cron-secret", "cron-secret"), true);
    const gate = captureAuthResult({
      cronSecret: "cron-secret",
      cronHeader: "cron-secret",
      userId: "",
    });
    assert.equal(gate.ok, true);
    assert.equal(gate.via, "cron");
  });

  it("틀린 크론 비밀값이고 로그인도 없으면 거절한다", () => {
    assert.equal(cronAuthorized("cron-secret", "wrong"), false);
    const gate = captureAuthResult({
      cronSecret: "cron-secret",
      cronHeader: "wrong",
      userId: "",
    });
    assert.equal(gate.ok, false);
    assert.equal(gate.status, 401);
  });

  it("로그인한 사용자는 화면의 지금 확인을 계속 쓸 수 있다", () => {
    const gate = captureAuthResult({
      cronSecret: "cron-secret",
      cronHeader: "",
      userId: "user-1",
    });
    assert.equal(gate.ok, true);
    assert.equal(gate.via, "user");
  });
});

describe("seen 기록", () => {
  it("저장이 실패하면 봤음으로 남기지 않는다", () => {
    assert.equal(shouldRecordSeen({ isComwel: true, saved: false, attachmentsSaved: false }), false);
    assert.equal(shouldRecordSeen({ isComwel: true, saved: true, attachmentsSaved: false }), false);
  });

  it("저장과 첨부 저장이 끝난 뒤에만 봤음으로 남긴다", () => {
    assert.equal(shouldRecordSeen({ isComwel: true, saved: true, attachmentsSaved: true }), true);
  });
});
