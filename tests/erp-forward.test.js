import { createHmac } from "node:crypto";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildFaxMultipart,
  buildSignedRequest,
  classifyKind,
  planHistoricalBatch,
  processForwardJob,
  resolveIntakeUrl,
  shouldEnqueue,
  shouldSendNow,
  signRawBody,
} from "../supabase/functions/_shared/erp-forward.js";

const SECRET = "test-intake-secret";
const PDF = new TextEncoder().encode("%PDF-1.4 sample");

function hexHmac(secret, timestamp, rawBody) {
  const prefix = Buffer.from(`${timestamp}.`);
  const body = Buffer.from(rawBody);
  return createHmac("sha256", secret).update(Buffer.concat([prefix, body])).digest("hex");
}

describe("서명 생성", () => {
  it("원문 바이트와 unix초로 HMAC-SHA256 헤더를 만든다", async () => {
    const t = 1700000000;
    const raw = new TextEncoder().encode("hello-body");
    const header = await signRawBody(SECRET, t, raw);
    const expected = hexHmac(SECRET, t, raw);
    assert.equal(header, `t=${t},v1=${expected}`);
  });

  it("multipart 원문 전체를 서명 대상으로 쓴다", async () => {
    const signed = await buildSignedRequest({
      secret: SECRET,
      timestamp: 1700000001,
      boundary: "bound123",
      filename: "scan.pdf",
      pdfBytes: PDF,
      fields: {
        mps_document_id: "fax-1",
        branch: "시흥지사",
        from_number: "0212345678",
        received_at: "2026-12-30T01:00:00.000Z",
        kind: "fax",
      },
    });
    const expected = hexHmac(SECRET, 1700000001, signed.body);
    assert.equal(signed.signature, `t=1700000001,v1=${expected}`);
    const text = new TextDecoder().decode(signed.body);
    assert.match(text, /name="mps_document_id"/);
    assert.match(text, /name="branch"/);
    assert.match(text, /name="from_number"/);
    assert.match(text, /name="received_at"/);
    assert.match(text, /name="kind"/);
    assert.match(text, /name="file"/);
    assert.equal(signed.contentType, "multipart/form-data; boundary=bound123");
  });

  it("기본 수신 경로를 붙인다", () => {
    assert.equal(resolveIntakeUrl("https://gjsupport.xyz"), "https://gjsupport.xyz/api/intake/v1/fax");
    assert.equal(
      resolveIntakeUrl("https://gjsupport.xyz/api/intake/v1/fax"),
      "https://gjsupport.xyz/api/intake/v1/fax",
    );
  });
});

describe("중복 방지", () => {
  it("이미 보낸 작업은 다시 보내지 않는다", async () => {
    let posted = 0;
    const result = await processForwardJob(
      { fax_id: "fax-1", client_id: "c1", status: "sent", attempts: 1 },
      {
        secret: SECRET,
        intakeUrl: "https://erp.example/api/intake/v1/fax",
        nowMs: () => Date.parse("2026-12-30T02:00:00Z"),
        getSetting: async () => ({ enabled: true, enabled_at: "2026-12-30T00:00:00Z" }),
        alreadySent: async () => true,
        getFax: async () => ({ id: "fax-1" }),
        getPdf: async () => PDF,
        getBranchName: async () => "시흥지사",
        postErp: async () => {
          posted += 1;
          return { ok: true, status: 200 };
        },
        markSent: async () => {},
        markRetry: async () => {},
        markSkipped: async () => {},
      },
    );
    assert.equal(result.action, "skip");
    assert.equal(result.reason, "duplicate");
    assert.equal(posted, 0);
  });

  it("전송 기록이 있으면 성공으로 닫고 다시 POST 하지 않는다", async () => {
    let posted = 0;
    let marked = 0;
    const result = await processForwardJob(
      { fax_id: "fax-2", client_id: "c1", status: "pending", attempts: 0, next_retry_at: "2026-12-30T00:00:00Z" },
      {
        secret: SECRET,
        intakeUrl: "https://erp.example/api/intake/v1/fax",
        nowMs: () => Date.parse("2026-12-30T02:00:00Z"),
        getSetting: async () => ({ enabled: true, enabled_at: "2026-12-30T00:00:00Z" }),
        alreadySent: async () => true,
        getFax: async () => ({
          id: "fax-2",
          client_id: "c1",
          received_at: "2026-12-30T01:00:00Z",
          file_name: "a.pdf",
        }),
        getPdf: async () => PDF,
        getBranchName: async () => "금천지사",
        postErp: async () => {
          posted += 1;
          return { ok: true, status: 200 };
        },
        markSent: async () => {
          marked += 1;
        },
        markRetry: async () => {},
        markSkipped: async () => {},
      },
    );
    assert.equal(result.reason, "duplicate");
    assert.equal(posted, 0);
    assert.equal(marked, 1);
  });
});

describe("재시도", () => {
  it("전송 실패 시 재시도 상태로 남긴다", async () => {
    const retries = [];
    const result = await processForwardJob(
      { fax_id: "fax-3", client_id: "c1", status: "pending", attempts: 0, next_retry_at: "2026-12-30T00:00:00Z" },
      {
        secret: SECRET,
        intakeUrl: "https://erp.example/api/intake/v1/fax",
        nowMs: () => Date.parse("2026-12-30T02:00:00Z"),
        getSetting: async () => ({ enabled: true, enabled_at: "2026-12-30T00:00:00Z" }),
        alreadySent: async () => false,
        getFax: async () => ({
          id: "fax-3",
          client_id: "c1",
          received_at: "2026-12-30T01:00:00Z",
          file_name: "a.pdf",
          from_number: "02999",
          kind: "fax",
        }),
        getPdf: async () => PDF,
        getBranchName: async () => "수원지사",
        postErp: async () => ({ ok: false, status: 503 }),
        markSent: async () => {},
        markRetry: async (id, attempts, next, err, status) => {
          retries.push({ id, attempts, next, err, status });
        },
        markSkipped: async () => {},
      },
    );
    assert.equal(result.action, "retry");
    assert.equal(retries.length, 1);
    assert.equal(retries[0].attempts, 1);
    assert.equal(retries[0].status, "pending");
    assert.ok(Date.parse(retries[0].next) > Date.parse("2026-12-30T02:00:00Z"));
  });

  it("재시도 시각이 지나기 전에는 보내지 않는다", () => {
    const gate = shouldSendNow(
      { status: "pending", attempts: 1, next_retry_at: "2026-12-30T03:00:00Z" },
      { enabled: true },
      Date.parse("2026-12-30T02:00:00Z"),
    );
    assert.equal(gate.ok, false);
    assert.equal(gate.reason, "not_due");
  });
});

describe("꺼짐 상태", () => {
  it("지사 설정이 꺼져 있으면 대기열에 넣지 않는다", () => {
    const gate = shouldEnqueue(
      {
        id: "fax-4",
        client_id: "c1",
        received_at: "2026-12-30T01:00:00Z",
        file_name: "a.pdf",
      },
      { enabled: false, enabled_at: null },
    );
    assert.equal(gate.ok, false);
    assert.equal(gate.reason, "disabled");
  });

  it("꺼져 있으면 ERP로 POST 하지 않는다", async () => {
    let posted = 0;
    const result = await processForwardJob(
      { fax_id: "fax-5", client_id: "c1", status: "pending", attempts: 0, next_retry_at: "2026-12-30T00:00:00Z" },
      {
        secret: SECRET,
        intakeUrl: "https://erp.example/api/intake/v1/fax",
        nowMs: () => Date.parse("2026-12-30T02:00:00Z"),
        getSetting: async () => ({ enabled: false, enabled_at: null }),
        alreadySent: async () => false,
        getFax: async () => ({ id: "fax-5", client_id: "c1", file_name: "a.pdf" }),
        getPdf: async () => PDF,
        getBranchName: async () => "안산지사",
        postErp: async () => {
          posted += 1;
          return { ok: true, status: 200 };
        },
        markSent: async () => {},
        markRetry: async () => {},
        markSkipped: async () => {},
      },
    );
    assert.equal(result.action, "hold");
    assert.equal(result.reason, "disabled");
    assert.equal(posted, 0);
  });

  it("켜기 전에 들어온 기존 문서는 보내지 않는다", () => {
    const gate = shouldEnqueue(
      {
        id: "old",
        client_id: "c1",
        received_at: "2026-12-01T00:00:00Z",
        file_name: "old.pdf",
      },
      { enabled: true, enabled_at: "2026-12-30T00:00:00Z" },
    );
    assert.equal(gate.ok, false);
    assert.equal(gate.reason, "before_enable");
  });
});

describe("보조", () => {
  it("스캔 표시가 있으면 종류를 scan으로 둔다", () => {
    assert.equal(classifyKind({ kind: "email", title: "스캔 서류" }), "scan");
    assert.equal(classifyKind({ kind: "fax" }), "fax");
  });

  it("일괄 전송은 force 없이는 비어 있다", () => {
    const ids = planHistoricalBatch([{ id: "a", file_name: "a.pdf" }]);
    assert.deepEqual(ids, []);
    assert.deepEqual(planHistoricalBatch([{ id: "a", file_name: "a.pdf" }], { force: true }), ["a"]);
  });

  it("multipart 필드 순서가 고정이다", () => {
    const mp = buildFaxMultipart(
      {
        mps_document_id: "id1",
        branch: "하남지사",
        from_number: "",
        received_at: "t",
        kind: "fax",
      },
      PDF,
      "a.pdf",
      "b",
    );
    const text = new TextDecoder().decode(mp.body);
    const i1 = text.indexOf("mps_document_id");
    const i2 = text.indexOf('name="branch"');
    const i3 = text.indexOf("from_number");
    const i4 = text.indexOf("received_at");
    const i5 = text.indexOf('name="kind"');
    const i6 = text.indexOf('name="file"');
    assert.ok(i1 < i2 && i2 < i3 && i3 < i4 && i4 < i5 && i5 < i6);
  });
});
