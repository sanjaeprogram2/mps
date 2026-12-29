/** MPS 팩스 PDF → 공정ERP 전송 공통 로직. 메일함(POP3)은 다루지 않는다. */

export const DEFAULT_INTAKE_PATH = "/api/intake/v1/fax";
export const MAX_ATTEMPTS = 8;
export const RETRY_SECONDS = [60, 300, 900, 1800, 3600, 7200, 14400, 28800];

const te = new TextEncoder();

export function resolveIntakeUrl(raw) {
  const base = String(raw || "").trim();
  if (!base) return "";
  if (/\/api\/intake\/v1\/fax\/?$/.test(base)) return base.replace(/\/$/, "");
  return base.replace(/\/$/, "") + DEFAULT_INTAKE_PATH;
}

export function classifyKind(fax) {
  const blob = `${fax?.title || ""} ${fax?.file_name || ""} ${fax?.keyword || ""}`;
  if (/스캔|scan/i.test(blob)) return "scan";
  if (fax?.kind === "email") return "email";
  if (fax?.kind === "scan") return "scan";
  return "fax";
}

export function isPdfFax(fax) {
  const name = `${fax?.file_name || ""} ${fax?.file_path || ""}`.toLowerCase();
  if (name.includes(".pdf")) return true;
  if (!fax?.file_name && fax?.file_path) return true;
  return false;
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

export function buildFaxMultipart(fields, pdfBytes, filename = "fax.pdf", boundary = "mpsfaxboundary") {
  const order = [
    "mps_document_id",
    "branch",
    "from_number",
    "received_at",
    "kind",
  ];
  const chunks = [];
  for (const name of order) {
    const value = fields[name] == null ? "" : String(fields[name]);
    chunks.push(te.encode(
      `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
    ));
  }
  const safeName = String(filename || "fax.pdf").replace(/["\r\n]/g, "_");
  chunks.push(te.encode(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${safeName}"\r\nContent-Type: application/pdf\r\n\r\n`,
  ));
  chunks.push(pdfBytes instanceof Uint8Array ? pdfBytes : new Uint8Array(pdfBytes));
  chunks.push(te.encode(`\r\n--${boundary}--\r\n`));
  return {
    boundary,
    contentType: `multipart/form-data; boundary=${boundary}`,
    body: concatBytes(chunks),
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

export async function buildSignedRequest({ secret, fields, pdfBytes, filename, timestamp, boundary }) {
  const ts = timestamp == null ? Math.floor(Date.now() / 1000) : timestamp;
  const mp = buildFaxMultipart(fields, pdfBytes, filename, boundary);
  const signature = await signRawBody(secret, ts, mp.body);
  return { ...mp, timestamp: ts, signature };
}

/** 나중에 기존 문서 일괄 전송을 붙일 때 쓰는 입구. 기본 경로에서는 호출하지 않는다. */
export function planHistoricalBatch(faxes, { force = false } = {}) {
  if (!force) return [];
  return (faxes || []).filter((f) => f && f.id && isPdfFax(f)).map((f) => f.id);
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

  let pdfBytes;
  try {
    pdfBytes = await deps.getPdf(fax);
  } catch (_) {
    const attempts = (job.attempts || 0) + 1;
    await deps.markRetry(job.fax_id, attempts, nextRetryAt(attempts, nowMs), "pdf_read_failed");
    return { action: "retry", reason: "pdf_read_failed", log: safeLog("retry", { fax_id: job.fax_id, reason: "pdf_read_failed", attempts }) };
  }

  const branchName = await deps.getBranchName(fax.client_id);
  const signed = await buildSignedRequest({
    secret,
    timestamp: Math.floor(nowMs / 1000),
    filename: fax.file_name || "fax.pdf",
    pdfBytes,
    fields: {
      mps_document_id: String(fax.id),
      branch: branchName || "",
      from_number: fax.from_number || "",
      received_at: fax.received_at || "",
      kind: classifyKind(fax),
    },
  });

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
