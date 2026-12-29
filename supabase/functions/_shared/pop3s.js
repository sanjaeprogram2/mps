/** POP3S 읽기. 메일을 지우지 않고(DELE 없음) UIDL로 이미 본 공단메일만 건너뛴다. */

export async function pop3FetchMessages({ host, port = 995, username, password, knownUidls = [], limit = 40 }) {
  const conn = await Deno.connectTls({ hostname: host, port });
  const reader = conn.readable.getReader();
  const writer = conn.writable.getWriter();
  let buf = new Uint8Array();

  async function readMore() {
    const { value, done } = await reader.read();
    if (done) return false;
    const next = new Uint8Array(buf.length + value.length);
    next.set(buf, 0);
    next.set(value, buf.length);
    buf = next;
    return true;
  }

  async function readLine() {
    while (true) {
      for (let i = 0; i < buf.length - 1; i++) {
        if (buf[i] === 13 && buf[i + 1] === 10) {
          const line = new TextDecoder().decode(buf.slice(0, i));
          buf = buf.slice(i + 2);
          return line;
        }
      }
      if (!(await readMore())) {
        const line = new TextDecoder().decode(buf);
        buf = new Uint8Array();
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

  async function cmd(line, multi = false) {
    await writer.write(new TextEncoder().encode(line + "\r\n"));
    const first = await readLine();
    if (!first.startsWith("+OK")) throw new Error("pop3_cmd");
    if (!multi) return first;
    return readDot();
  }

  try {
    const greet = await readLine();
    if (!greet.startsWith("+OK")) throw new Error("pop3_greet");
    await cmd("USER " + username);
    await cmd("PASS " + password);
    const uidlText = await cmd("UIDL", true);
    const known = new Set(knownUidls);
    const pending = [];
    for (const line of uidlText.split(/\r?\n/)) {
      const m = line.trim().match(/^(\d+)\s+(\S+)/);
      if (!m) continue;
      if (known.has(m[2])) continue;
      pending.push({ num: m[1], uidl: m[2] });
    }
    const batch = pending.slice(-Math.max(1, limit));
    const items = [];
    for (const row of batch) {
      const raw = await cmd("RETR " + row.num, true);
      items.push({ uidl: row.uidl, raw });
    }
    try { await cmd("QUIT"); } catch (_) {}
    return items;
  } finally {
    try { reader.releaseLock(); } catch (_) {}
    try { writer.releaseLock(); } catch (_) {}
    try { conn.close(); } catch (_) {}
  }
}

export function pop3Host(host) {
  const h = String(host || "pop3s.hiworks.com").trim();
  return h.replace(/^pop3s?:\/\//, "").replace(/:\d+$/, "") || "pop3s.hiworks.com";
}
