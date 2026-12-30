/** MPS 팩스·공단메일 → 공정ERP 전송. 형식은 ERP PR #317 JSON+base64 와 같다. 메일함(POP3)은 다루지 않는다. */

export const DEFAULT_INTAKE_PATH = "/api/intake/v1/fax";
export const MAX_ATTEMPTS = 8;
export const RETRY_SECONDS = [60, 300, 900, 1800, 3600, 7200, 14400, 28800];
export const MAX_COMWEL_ATTACHMENTS = 20;
export const MAX_PDF_BYTES = 20 * 1024 * 1024;
export const FORWARD_BATCH = 5;

const te = new TextEncoder();

export function resolveIntakeUrl(raw) {
  const base = String(raw || "").trim();
  if (!base) return "";
  if (/\/api\/intake\/v1\/fax\/?$/.test(base)) return base.replace(/\/$/, "");
  return base.replace(/\/$/, "") + DEFAULT_INTAKE_PATH;
}

export function classifyKind(fax) {
  if (fax?.kind === "comwel" || fax?.kind === "공단메일") return "공단메일";
  const blob = `${fax?.title || ""} ${fax?.file_name || ""} ${fax?.keyword || ""}`;
  if (fax?.kind === "scan" || /스캔|scan/i.test(blob)) return "scan";
  return "fax";
}

export function isComwelFax(fax) {
  return classifyKind(fax) === "공단메일";
}

export function isPdfFax(fax) {
  const name = `${fax?.file_name || ""} ${fax?.file_path || ""}`.toLowerCase();
  if (name.includes(".pdf")) return true;
  if (!fax?.file_name && fax?.file_path) return true;
  return false;
}

export function branchForErp(name) {
  const s = String(name || "").trim();
  const m = s.match(/(\S+지사)/);
  return m ? m[1] : s;
}

export function shouldEnqueue(fax, setting) {
  if (!fax || !fax.id) return { ok: false, reason: "no_fax" };
  if (!fax.client_id) return { ok: false, reason: "no_branch" };
  if (!setting || !setting.enabled) return { ok: false, reason: "disabled" };
  if (!setting.enabled_at) return { ok: false, reason: "disabled" };
  const received = Date.parse(fax.received_at || fax.created_at || "");
  const since = Date.parse(setting.enabled_at);
  if (!Number.isFinite(received) || !Number.isFinite(since) || received < since) {
    return { ok: false, reason: "before_enable" };
  }
  if (isComwelFax(fax)) return { ok: true, reason: "ok" };
  if (!isPdfFax(fax)) return { ok: false, reason: "not_pdf" };
  return { ok: true, reason: "ok" };
}

export function shouldSendNow(job, setting, nowMs = Date.now()) {
  if (!job) return { ok: false, reason: "no_job" };
  if (job.status === "sent") return { ok: false, reason: "duplicate" };
  if (!setting || !setting.enabled) return { ok: false, reason: "disabled" };
  if (job.status === "skipped") return { ok: false, reason: "skipped" };
  const due = Date.parse(job.next_retry_at || 0);
  if (Number.isFinite(due) && due > nowMs) return { ok: false, reason: "not_due" };
  if ((job.attempts || 0) >= MAX_ATTEMPTS && job.status === "failed") {
    return { ok: false, reason: "exhausted" };
  }
  return { ok: true, reason: "ok" };
}

export function nextRetryAt(attempts, nowMs = Date.now()) {
  const idx = Math.max(0, Math.min(RETRY_SECONDS.length - 1, (attempts || 1) - 1));
  return new Date(nowMs + RETRY_SECONDS[idx] * 1000).toISOString();
}

export function safeLog(event, extra = {}) {
  const allow = ["fax_id", "status", "attempts", "reason", "http", "branch_id"];
  const out = { event };
  for (const k of allow) {
    if (extra[k] != null && extra[k] !== "") out[k] = extra[k];
  }
  return out;
}

function concatBytes(parts) {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export function decodeFaxFileData(value) {
  if (value == null || value === "") return null;
  if (value instanceof Uint8Array) return value;
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (Array.isArray(value)) return new Uint8Array(value);
  let s = String(value).trim();
  if (!s) return null;
  const comma = s.indexOf(",");
  if (s.startsWith("data:") && comma >= 0) s = s.slice(comma + 1).trim();
  if (s.startsWith("\\x") || s.startsWith("\\X")) {
    const hex = s.slice(2);
    if (hex.length % 2 !== 0 || /[^0-9a-fA-F]/.test(hex)) throw new Error("bad_file_data");
    const out = new Uint8Array(hex.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    return out;
  }
  const clean = s.replace(/\s+/g, "");
  const bin = atob(clean);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function assertPdfBytes(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  if (data.length < 4) throw new Error("not_pdf");
  const head = String.fromCharCode(data[0], data[1], data[2], data[3]);
  if (head !== "%PDF") throw new Error("not_pdf");
  if (data.length > MAX_PDF_BYTES) throw new Error("pdf_too_large");
  return data;
}

export async function readFaxPdf(fax, io) {
  if (fax?.file_data) return assertPdfBytes(decodeFaxFileData(fax.file_data));
  if (fax?.file_path && io?.download) return assertPdfBytes(await io.download(fax.file_path));
  const attachments = io?.listAttachments ? await io.listAttachments(fax?.id) : [];
  for (const att of attachments || []) {
    const name = `${att.file_name || ""} ${att.file_path || ""}`.toLowerCase();
    if (!name.includes(".pdf") && att.content_type !== "application/pdf") continue;
    if (att.bytes) return assertPdfBytes(att.bytes);
    if (att.file_path && io?.download) return assertPdfBytes(await io.download(att.file_path));
  }
  throw new Error("no_file");
}

export function bytesToBase64(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < u8.length; i += chunk) {
    bin += String.fromCharCode(...u8.subarray(i, i + chunk));
  }
  return btoa(bin);
}

export function encodeJsonBody(payload) {
  return te.encode(JSON.stringify(payload));
}

export function buildFaxPayload(fields, pdfBytes) {
  return {
    mps_doc_id: String(fields.mps_doc_id || ""),
    kind: fields.kind === "scan" ? "scan" : "fax",
    branch: String(fields.branch || ""),
    fax_from: String(fields.fax_from || ""),
    received_at: String(fields.received_at || ""),
    filename: String(fields.filename || "fax.pdf"),
    pdf_base64: bytesToBase64(pdfBytes),
  };
}

export function buildComwelPayload(fields, attachments) {
  const files = (attachments || []).slice(0, MAX_COMWEL_ATTACHMENTS).map((att, idx) => ({
    filename: String(att.filename || `attach-${idx + 1}`),
    content_type: String(att.contentType || att.content_type || "application/octet-stream"),
    content_base64: bytesToBase64(att.bytes),
  }));
  return {
    mps_doc_id: String(fields.mps_doc_id || ""),
    kind: "공단메일",
    branch: String(fields.branch || ""),
    received_at: String(fields.received_at || ""),
    mail_from: String(fields.mail_from || ""),
    mail_subject: String(fields.mail_subject || ""),
    mail_body: String(fields.mail_body || ""),
    attachments: files,
  };
}

export async function hmacSha256Hex(secret, bytes) {
  const key = await crypto.subtle.importKey(
    "raw",
    te.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, bytes);
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function signRawBody(secret, timestamp, rawBody) {
  const prefix = te.encode(`${timestamp}.`);
  const body = rawBody instanceof Uint8Array ? rawBody : new Uint8Array(rawBody);
  const payload = concatBytes([prefix, body]);
  const hex = await hmacSha256Hex(secret, payload);
  return `t=${timestamp},v1=${hex}`;
}

export async function buildSignedJsonRequest({ secret, payload, timestamp }) {
  const ts = timestamp == null ? Math.floor(Date.now() / 1000) : timestamp;
  const body = encodeJsonBody(payload);
  const signature = await signRawBody(secret, ts, body);
  return {
    contentType: "application/json",
    body,
    timestamp: ts,
    signature,
    payload,
  };
}

/** 나중에 기존 문서 일괄 전송을 붙일 때 쓰는 입구. 기본 경로에서는 호출하지 않는다. */
export function planHistoricalBatch(faxes, { force = false } = {}) {
  if (!force) return [];
  return (faxes || []).filter((f) => f && f.id && (isPdfFax(f) || isComwelFax(f))).map((f) => f.id);
}

export async function processForwardJob(job, deps) {
  const nowMs = deps.nowMs ? deps.nowMs() : Date.now();
  const setting = await deps.getSetting(job.client_id);
  const gate = shouldSendNow(job, setting, nowMs);
  if (!gate.ok) {
    if (gate.reason === "disabled") {
      return { action: "hold", reason: "disabled", log: safeLog("hold", { fax_id: job.fax_id, reason: "disabled" }) };
    }
    if (gate.reason === "duplicate") {
      return { action: "skip", reason: "duplicate", log: safeLog("skip", { fax_id: job.fax_id, reason: "duplicate" }) };
    }
    return { action: "wait", reason: gate.reason, log: safeLog("wait", { fax_id: job.fax_id, reason: gate.reason }) };
  }

  if (await deps.alreadySent(job.fax_id)) {
    await deps.markSent(job.fax_id);
    return { action: "skip", reason: "duplicate", log: safeLog("skip", { fax_id: job.fax_id, reason: "duplicate" }) };
  }

  const fax = await deps.getFax(job.fax_id);
  const enqueue = shouldEnqueue(fax, setting);
  if (!enqueue.ok) {
    await deps.markSkipped(job.fax_id, enqueue.reason);
    return { action: "skip", reason: enqueue.reason, log: safeLog("skip", { fax_id: job.fax_id, reason: enqueue.reason }) };
  }

  const secret = deps.secret;
  const url = deps.intakeUrl;
  if (!secret || !url) {
    const attempts = (job.attempts || 0) + 1;
    await deps.markRetry(job.fax_id, attempts, nextRetryAt(attempts, nowMs), "missing_config");
    return { action: "retry", reason: "missing_config", log: safeLog("retry", { fax_id: job.fax_id, reason: "missing_config", attempts }) };
  }

  const branchName = branchForErp(await deps.getBranchName(fax.client_id));
  let signed;
  if (isComwelFax(fax)) {
    let attachments = [];
    try {
      attachments = deps.getAttachments ? await deps.getAttachments(fax) : [];
    } catch (_) {
      const attempts = (job.attempts || 0) + 1;
      await deps.markRetry(job.fax_id, attempts, nextRetryAt(attempts, nowMs), "attach_read_failed");
      return { action: "retry", reason: "attach_read_failed", log: safeLog("retry", { fax_id: job.fax_id, reason: "attach_read_failed", attempts }) };
    }
    signed = await buildSignedJsonRequest({
      secret,
      timestamp: Math.floor(nowMs / 1000),
      payload: buildComwelPayload({
        mps_doc_id: String(fax.id),
        branch: branchName,
        received_at: fax.received_at || "",
        mail_from: fax.mail_from || fax.from_number || "",
        mail_subject: fax.mail_subject || fax.title || "",
        mail_body: fax.mail_body || "",
      }, attachments),
    });
  } else {
    let pdfBytes;
    try {
      pdfBytes = await deps.getPdf(fax);
    } catch (err) {
      if (err && err.message === "pdf_too_large") {
        await deps.markSkipped(job.fax_id, "pdf_too_large");
        return { action: "skip", reason: "pdf_too_large", log: safeLog("skip", { fax_id: job.fax_id, reason: "pdf_too_large" }) };
      }
      const attempts = (job.attempts || 0) + 1;
      await deps.markRetry(job.fax_id, attempts, nextRetryAt(attempts, nowMs), "pdf_read_failed");
      return { action: "retry", reason: "pdf_read_failed", log: safeLog("retry", { fax_id: job.fax_id, reason: "pdf_read_failed", attempts }) };
    }
    signed = await buildSignedJsonRequest({
      secret,
      timestamp: Math.floor(nowMs / 1000),
      payload: buildFaxPayload({
        mps_doc_id: String(fax.id),
        kind: classifyKind(fax),
        branch: branchName,
        fax_from: fax.from_number || "",
        received_at: fax.received_at || "",
        filename: fax.file_name || "fax.pdf",
      }, pdfBytes),
    });
  }

  let http = 0;
  try {
    const res = await deps.postErp(url, signed);
    http = res.status;
    if (res.ok || http === 409) {
      await deps.markSent(job.fax_id);
      return { action: "sent", reason: "ok", log: safeLog("sent", { fax_id: job.fax_id, http, branch_id: fax.client_id }) };
    }
  } catch (_) {
    http = 0;
  }

  const attempts = (job.attempts || 0) + 1;
  const status = attempts >= MAX_ATTEMPTS ? "failed" : "pending";
  await deps.markRetry(job.fax_id, attempts, nextRetryAt(attempts, nowMs), `http_${http || "network"}`, status);
  return { action: "retry", reason: "send_failed", log: safeLog("retry", { fax_id: job.fax_id, attempts, http }) };
}
