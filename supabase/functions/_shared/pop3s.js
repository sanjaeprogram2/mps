/** POP3S 읽기. 메일을 지우지 않는다. 공단메일이 아니면 헤더만 본다. */
import { planHeaderBatch, planNewestBatch } from "./comwel-mail.js";

function createReader(conn) {
  const reader = conn.readable.getReader();
  let buf = new Uint8Array();
  let start = 0;

  async function readMore() {
    const { value, done } = await reader.read();
    if (done) return false;
    if (start > 0) {
      buf = buf.slice(start);
      start = 0;
    }
    const next = new Uint8Array(buf.length + value.length);
    next.set(buf, 0);
    next.set(value, buf.length);
    buf = next;
    return true;
  }

  async function readLine() {
    while (true) {
      for (let i = start; i < buf.length - 1; i++) {
        if (buf[i] === 13 && buf[i + 1] === 10) {
          const line = new TextDecoder().decode(buf.subarray(start, i));
          start = i + 2;
          return line;
        }
      }
      if (!(await readMore())) {
        const line = new TextDecoder().decode(buf.subarray(start));
        buf = new Uint8Array();
        start = 0;
        return line;
      }
    }
  }

  async function readDot() {
    const chunks = [];
    while (true) {
      const line = await readLine();
      if (line === ".") break;
      chunks.push(line.startsWith("..") ? line.slice(1) : line);
    }
    return chunks.join("\r\n");
  }

  return { reader, readLine, readDot };
}

export async function pop3ScanMailbox({
  host,
  port = 995,
  username,
  password,
  knownUidls = [],
  headerLimit = 12,
  fullLimit = 2,
  deadlineMs = Date.now() + 12000,
  order = "oldest",
  isComwelHeaders,
}) {
  const conn = await Deno.connectTls({ hostname: host, port });
  const writer = conn.writable.getWriter();
  const io = createReader(conn);

  async function cmd(line, multi = false) {
    await writer.write(new TextEncoder().encode(line + "\r\n"));
    const first = await io.readLine();
    if (!first.startsWith("+OK")) throw new Error("pop3_cmd");
    if (!multi) return first;
    return io.readDot();
  }

  try {
    const greet = await io.readLine();
    if (!greet.startsWith("+OK")) throw new Error("pop3_greet");
    await cmd("USER " + username);
    await cmd("PASS " + password);
    const uidlText = await cmd("UIDL", true);
    const uidlRows = [];
    for (const line of uidlText.split(/\r?\n/)) {
      const m = line.trim().match(/^(\d+)\s+(\S+)/);
      if (!m) continue;
      uidlRows.push({ num: m[1], uidl: m[2] });
    }
    const known = knownUidls instanceof Set ? knownUidls : new Set(knownUidls);
    const pendingCount = uidlRows.filter((row) => !known.has(row.uidl)).length;
    const batch = order === "newest"
      ? planNewestBatch(uidlRows, known, headerLimit)
      : planHeaderBatch(uidlRows, known, headerLimit);
    const items = [];
    let fullFetched = 0;
    let headersChecked = 0;
    let stoppedEarly = false;
    for (const row of batch) {
      if (Date.now() >= deadlineMs) {
        stoppedEarly = true;
        break;
      }
      const headers = await cmd("TOP " + row.num + " 0", true);
      headersChecked += 1;
      const comwel = isComwelHeaders ? isComwelHeaders(headers) : false;
      if (!comwel) {
        items.push({ uidl: row.uidl, headers, raw: "", comwel: false });
        continue;
      }
      if (fullFetched >= fullLimit || Date.now() >= deadlineMs) {
        stoppedEarly = true;
        continue;
      }
      const raw = await cmd("RETR " + row.num, true);
      fullFetched += 1;
      items.push({ uidl: row.uidl, headers, raw, comwel: true });
    }
    try { await cmd("QUIT"); } catch (_) {}
    return { items, pending: pendingCount, stoppedEarly, fullFetched, headersChecked };
  } finally {
    try { io.reader.releaseLock(); } catch (_) {}
    try { writer.releaseLock(); } catch (_) {}
    try { conn.close(); } catch (_) {}
  }
}

export function pop3Host(host) {
  const h = String(host || "pop3s.hiworks.com").trim();
  return h.replace(/^pop3s?:\/\//, "").replace(/:\d+$/, "") || "pop3s.hiworks.com";
}
