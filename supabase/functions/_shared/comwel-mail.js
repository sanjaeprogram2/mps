/** 근로복지공단 메일 분류와 MIME 해석. POP3 접속 방식은 바꾸지 않는다. */

const te = new TextDecoder("utf-8", { fatal: false });
const td = new TextDecoder("latin1");

export function senderAddress(fromHeader) {
  const raw = String(fromHeader || "");
  const angle = raw.match(/<([^>]+)>/);
  const addr = (angle ? angle[1] : raw).trim();
  const m = addr.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  return m ? m[0] : addr;
}

export function senderDomain(fromHeader) {
  const addr = senderAddress(fromHeader);
  const at = addr.lastIndexOf("@");
  return at >= 0 ? addr.slice(at + 1).toLowerCase() : "";
}

export function isComwelSender(fromHeader) {
  const d = senderDomain(fromHeader);
  return d === "comwel.or.kr" || d.endsWith(".comwel.or.kr");
}

export function fromHeaderOf(headerText) {
  const unfolded = String(headerText || "").replace(/\r?\n[ \t]+/g, " ");
  for (const line of unfolded.split(/\r?\n/)) {
    if (/^from:/i.test(line)) return line.slice(5).trim();
  }
  return "";
}

export function isComwelHeaderBlock(headerText) {
  return isComwelSender(fromHeaderOf(headerText));
}

export const CAPTURE_HEADER_LIMIT = 12;
export const CAPTURE_NEWEST_HEADER_LIMIT = 8;
export const CAPTURE_NEWEST_HEADER_TOTAL = 40;
export const CAPTURE_FULL_LIMIT = 2;
export const CAPTURE_WALL_MS = 12000;
export const CAPTURE_BACKLOG_RESERVE_MS = 2500;

export function pickRoundRobinAccount(accounts, nowMs = Date.now()) {
  const list = (accounts || []).filter((a) => a && a.id != null);
  if (!list.length) return null;
  const idx = Math.floor(nowMs / 60000) % list.length;
  return list[idx];
}

export function rotateAccounts(accounts, nowMs = Date.now()) {
  const list = (accounts || []).filter((a) => a && a.id != null);
  if (!list.length) return [];
  const idx = Math.floor(nowMs / 60000) % list.length;
  return list.slice(idx).concat(list.slice(0, idx));
}

function unseenUidlRows(uidlRows, knownUidls) {
  const known = knownUidls instanceof Set ? knownUidls : new Set(knownUidls || []);
  const pending = [];
  for (const row of uidlRows || []) {
    if (!row || !row.uidl || known.has(row.uidl)) continue;
    pending.push(row);
  }
  return pending;
}

export function planHeaderBatch(uidlRows, knownUidls, limit = CAPTURE_HEADER_LIMIT) {
  return unseenUidlRows(uidlRows, knownUidls).slice(0, Math.max(0, limit));
}

export function planNewestBatch(uidlRows, knownUidls, limit = CAPTURE_NEWEST_HEADER_LIMIT) {
  const pending = unseenUidlRows(uidlRows, knownUidls);
  const n = Math.max(0, limit);
  if (!n) return [];
  return pending.slice(Math.max(0, pending.length - n)).reverse();
}

export function shouldRunBacklog({
  startedAt,
  nowMs = Date.now(),
  wallMs = CAPTURE_WALL_MS,
  reserveMs = CAPTURE_BACKLOG_RESERVE_MS,
  fullFetched = 0,
  fullLimit = CAPTURE_FULL_LIMIT,
} = {}) {
  if (fullFetched >= fullLimit) return false;
  return wallMs - (nowMs - startedAt) >= reserveMs;
}

export function shouldStopCapture({ startedAt, nowMs = Date.now(), wallMs = CAPTURE_WALL_MS, fullFetched = 0, fullLimit = CAPTURE_FULL_LIMIT }) {
  if (nowMs - startedAt >= wallMs) return true;
  if (fullFetched >= fullLimit) return true;
  return false;
}

export function decodeEncodedWord(value) {
  return String(value || "").replace(/=\?([^?]+)\?([bqBQ])\?([^?]*)\?=/g, (_, cs, enc, data) => {
    try {
      const charset = String(cs || "utf-8").toLowerCase();
      let bytes;
      if (String(enc).toUpperCase() === "B") {
        bytes = b64ToBytes(data.replace(/\s+/g, ""));
      } else {
        bytes = qpToBytes(String(data).replace(/_/g, " "));
      }
      return decodeBytes(bytes, charset);
    } catch (_) {
      return data;
    }
  });
}

function decodeBytes(bytes, charset) {
  try {
    return new TextDecoder(charset || "utf-8", { fatal: false }).decode(bytes);
  } catch (_) {
    return te.decode(bytes);
  }
}

function b64ToBytes(s) {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function qpToBytes(s) {
  const clean = String(s || "").replace(/=\r?\n/g, "");
  const out = [];
  for (let i = 0; i < clean.length; i++) {
    if (clean[i] === "=" && /[0-9A-Fa-f]{2}/.test(clean.slice(i + 1, i + 3))) {
      out.push(parseInt(clean.slice(i + 1, i + 3), 16));
      i += 2;
    } else out.push(clean.charCodeAt(i) & 0xff);
  }
  return new Uint8Array(out);
}

function splitHeadBody(raw) {
  const text = typeof raw === "string" ? raw : td.decode(raw);
  const idx = text.search(/\r?\n\r?\n/);
  if (idx < 0) return { head: text, body: "" };
  const sep = text.slice(idx).match(/^\r?\n\r?\n/)[0];
  return { head: text.slice(0, idx), body: text.slice(idx + sep.length) };
}

function parseHeaders(head) {
  const unfolded = String(head || "").replace(/\r?\n[ \t]+/g, " ");
  const headers = {};
  for (const line of unfolded.split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i < 0) continue;
    const k = line.slice(0, i).trim().toLowerCase();
    const v = line.slice(i + 1).trim();
    headers[k] = headers[k] ? headers[k] + ", " + v : v;
  }
  return headers;
}

function headerParam(value, name) {
  const re = new RegExp(name + "\\*?=(?:\"([^\"]+)\"|([^;\\s]+))", "i");
  const m = String(value || "").match(re);
  if (!m) return "";
  let v = m[1] || m[2] || "";
  if (/%[0-9A-Fa-f]{2}/.test(v)) {
    try { v = decodeURIComponent(v.replace(/^[^']*''/, "")); } catch (_) {}
  }
  return decodeEncodedWord(v);
}

function decodePartBody(body, encoding) {
  const enc = String(encoding || "7bit").toLowerCase();
  if (enc === "base64") return b64ToBytes(String(body || "").replace(/\s+/g, ""));
  if (enc === "quoted-printable") return qpToBytes(body);
  return new TextEncoder().encode(String(body || ""));
}

function walk(raw, attachments, texts) {
  const { head, body } = splitHeadBody(raw);
  const headers = parseHeaders(head);
  const ctype = headers["content-type"] || "text/plain";
  const disp = headers["content-disposition"] || "";
  const filename = headerParam(disp, "filename") || headerParam(ctype, "name");
  if (/multipart\//i.test(ctype)) {
    const boundary = headerParam(ctype, "boundary");
    if (!boundary) return;
    const parts = String(body).split("--" + boundary);
    for (const part of parts) {
      const p = part.replace(/^\r?\n/, "").replace(/\r?\n$/, "");
      if (!p || p === "--" || p.startsWith("--")) continue;
      walk(p, attachments, texts);
    }
    return;
  }
  const bytes = decodePartBody(body, headers["content-transfer-encoding"]);
  const isAttach = /attachment/i.test(disp) || Boolean(filename);
  if (isAttach && filename) {
    attachments.push({
      filename,
      contentType: ctype.split(";")[0].trim() || "application/octet-stream",
      bytes,
    });
    return;
  }
  if (/^text\/plain/i.test(ctype)) {
    const cs = headerParam(ctype, "charset") || "utf-8";
    texts.plain.push(decodeBytes(bytes, cs));
  } else if (/^text\/html/i.test(ctype)) {
    const cs = headerParam(ctype, "charset") || "utf-8";
    texts.html.push(decodeBytes(bytes, cs));
  }
}

function htmlToText(html) {
  return String(html || "")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function parseRfc822(raw) {
  const { head } = splitHeadBody(raw);
  const headers = parseHeaders(head);
  const attachments = [];
  const texts = { plain: [], html: [] };
  walk(raw, attachments, texts);
  const bodyText = (texts.plain.join("\n").trim() || htmlToText(texts.html.join("\n")));
  return {
    from: decodeEncodedWord(headers.from || ""),
    fromEmail: senderAddress(headers.from || ""),
    subject: decodeEncodedWord(headers.subject || ""),
    date: headers.date || "",
    messageId: headers["message-id"] || "",
    bodyText,
    attachments,
    comwel: isComwelSender(headers.from || ""),
  };
}

export function cronAuthorized(secret, header) {
  return Boolean(secret) && String(header || "") === String(secret);
}

export function captureAuthResult({ cronSecret, cronHeader, userId }) {
  if (cronAuthorized(cronSecret, cronHeader)) return { ok: true, via: "cron" };
  if (userId) return { ok: true, via: "user" };
  return { ok: false, status: 401, error: "로그인이 필요해요" };
}

export function shouldRecordSeen({ isComwel, saved, attachmentsSaved }) {
  if (!isComwel) return true;
  return Boolean(saved && attachmentsSaved);
}

export function safeMailLog(event, extra = {}) {
  const allow = ["account_id", "saved", "skipped", "reason", "attachment_count"];
  const out = { event };
  for (const k of allow) {
    if (extra[k] != null && extra[k] !== "") out[k] = extra[k];
  }
  return out;
}
