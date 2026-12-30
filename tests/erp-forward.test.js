import { createHmac } from "node:crypto";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  branchForErp,
  buildComwelPayload,
  buildFaxPayload,
  buildSignedJsonRequest,
  bytesToBase64,
  classifyKind,
  decodeFaxFileData,
  readFaxPdf,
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

  it("JSON 원문 바이트를 서명 대상으로 쓴다", async () => {
    const payload = buildFaxPayload({
      mps_doc_id: "fax-1",
      kind: "fax",
      branch: "시흥지사",
      fax_from: "0212345678",
      received_at: "2026-12-30T01:00:00Z",
      filename: "fax.pdf",
    }, PDF);
    const signed = await buildSignedJsonRequest({
      secret: SECRET,
      timestamp: 1700000001,
      payload,
    });
    const expected = hexHmac(SECRET, 1700000001, signed.body);
    assert.equal(signed.signature, `t=1700000001,v1=${expected}`);
    assert.equal(signed.contentType, "application/json");
    const body = JSON.parse(new TextDecoder().decode(signed.body));
    assert.equal(body.mps_doc_id, "fax-1");
    assert.equal(body.kind, "fax");
    assert.equal(body.branch, "시흥지사");
    assert.equal(body.fax_from, "0212345678");
    assert.equal(body.received_at, "2026-12-30T01:00:00Z");
    assert.equal(body.filename, "fax.pdf");
    assert.equal(body.pdf_base64, bytesToBase64(PDF));
    assert.equal(body.mps_document_id, undefined);
    assert.equal(body.from_number, undefined);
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
    let postedBody = null;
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
        postErp: async (_url, signed) => {
          postedBody = JSON.parse(new TextDecoder().decode(signed.body));
          return { ok: false, status: 503 };
        },
        markSent: async () => {},
        markRetry: async (id, attempts, next, err, status) => {
          retries.push({ id, attempts, next, err, status });
        },
        markSkipped: async () => {},
      },
    );
    assert.equal(result.action, "retry");
    assert.equal(postedBody.mps_doc_id, "fax-3");
    assert.equal(postedBody.fax_from, "02999");
    assert.equal(postedBody.kind, "fax");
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

describe("PDF 읽기", () => {
  it("file_data base64 에서 PDF를 읽는다", async () => {
    const b64 = Buffer.from(PDF).toString("base64");
    const bytes = await readFaxPdf({ id: "1", file_data: b64 }, {});
    assert.equal(new TextDecoder().decode(bytes), "%PDF-1.4 sample");
  });

  it("bytea hex 형식도 읽는다", () => {
    const hex = "\\x" + Buffer.from(PDF).toString("hex");
    const bytes = decodeFaxFileData(hex);
    assert.equal(new TextDecoder().decode(bytes), "%PDF-1.4 sample");
  });

  it("file_data 가 없으면 file_path 저장소로 넘어간다", async () => {
    let downloaded = "";
    const bytes = await readFaxPdf({ id: "2", file_path: "a/b.pdf" }, {
      download: async (path) => {
        downloaded = path;
        return PDF;
      },
    });
    assert.equal(downloaded, "a/b.pdf");
    assert.equal(bytes[0], 0x25);
  });

  it("첨부가 여러 개면 PDF 첨부를 고른다", async () => {
    const bytes = await readFaxPdf({ id: "3" }, {
      listAttachments: async () => ([
        { file_name: "note.hwp", file_path: "x/note.hwp", content_type: "application/x-hwp" },
        { file_name: "scan.pdf", file_path: "x/scan.pdf", content_type: "application/pdf" },
      ]),
      download: async (path) => {
        assert.equal(path, "x/scan.pdf");
        return PDF;
      },
    });
    assert.equal(new TextDecoder().decode(bytes).startsWith("%PDF"), true);
  });
});

describe("보조", () => {
  it("스캔과 공단메일 종류를 ERP 값으로 맞춘다", () => {
    assert.equal(classifyKind({ kind: "email", title: "스캔 서류" }), "scan");
    assert.equal(classifyKind({ kind: "fax" }), "fax");
    assert.equal(classifyKind({ kind: "comwel" }), "공단메일");
    assert.equal(branchForErp("공정노무법인 시흥지사"), "시흥지사");
  });

  it("공단메일은 PDF가 없어도 보낼 수 있다", () => {
    const gate = shouldEnqueue(
      { id: "c1", client_id: "b1", kind: "comwel", received_at: "2026-12-30T01:00:00Z", title: "안내" },
      { enabled: true, enabled_at: "2026-12-30T00:00:00Z" },
    );
    assert.equal(gate.ok, true);
  });

  it("일괄 전송은 force 없이는 비어 있다", () => {
    const ids = planHistoricalBatch([{ id: "a", file_name: "a.pdf" }]);
    assert.deepEqual(ids, []);
    assert.deepEqual(planHistoricalBatch([{ id: "a", file_name: "a.pdf" }], { force: true }), ["a"]);
  });

  it("공단메일 JSON에 ERP PR #317 필드를 넣는다", async () => {
    const hwp = new TextEncoder().encode("HWP");
    const pdf = new TextEncoder().encode("%PDF");
    const payload = buildComwelPayload({
      mps_doc_id: "mail-1",
      branch: "시흥",
      received_at: "2026-12-30T02:00:00Z",
      mail_from: "notice@comwel.or.kr",
      mail_subject: "요양 관련 안내",
      mail_body: "메일 본문 텍스트",
    }, [
      { filename: "opinion.pdf", contentType: "application/pdf", bytes: pdf },
      { filename: "note.hwpx", contentType: "application/hwp+zip", bytes: hwp },
    ]);
    const signed = await buildSignedJsonRequest({
      secret: SECRET,
      timestamp: 1700000002,
      payload,
    });
    const expected = hexHmac(SECRET, 1700000002, signed.body);
    assert.equal(signed.signature, `t=1700000002,v1=${expected}`);
    const body = JSON.parse(new TextDecoder().decode(signed.body));
    assert.equal(body.kind, "공단메일");
    assert.equal(body.mail_from, "notice@comwel.or.kr");
    assert.equal(body.mail_subject, "요양 관련 안내");
    assert.equal(body.mail_body, "메일 본문 텍스트");
    assert.equal(body.attachments.length, 2);
    assert.equal(body.attachments[0].filename, "opinion.pdf");
    assert.equal(body.attachments[0].content_type, "application/pdf");
    assert.equal(body.attachments[0].content_base64, bytesToBase64(pdf));
    assert.equal(body.attachments[1].filename, "note.hwpx");
    assert.equal(body.subject, undefined);
    assert.equal(body.body_text, undefined);
    assert.equal(body.from_email, undefined);
  });
});
