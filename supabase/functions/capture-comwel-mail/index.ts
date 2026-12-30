// 지사 팩스 메일함에서 comwel.or.kr 메일만 공단메일로 저장한다.
// 기존 fetch-fax-mail 의 POP3 팩스 처리는 호출하지 않고, 메일도 지우지 않는다.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import {
  CAPTURE_FULL_LIMIT,
  CAPTURE_HEADER_LIMIT,
  CAPTURE_NEWEST_HEADER_LIMIT,
  CAPTURE_NEWEST_HEADER_TOTAL,
  CAPTURE_WALL_MS,
  captureAuthResult,
  isComwelHeaderBlock,
  parseRfc822,
  pickRoundRobinAccount,
  rotateAccounts,
  safeMailLog,
  shouldRecordSeen,
  shouldRunBacklog,
} from "../_shared/comwel-mail.js";
import { pop3Host, pop3ScanMailbox } from "../_shared/pop3s.js";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-background, x-erp-forward-cron",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}

function safeName(name: string) {
  return String(name || "attach.bin").replace(/[\\/:*?"<>|\r\n]/g, "_").slice(0, 180);
}

async function saveAttachments(
  sb: ReturnType<typeof createClient>,
  clientId: string,
  faxId: string,
  attachments: { filename: string; contentType: string; bytes: Uint8Array }[],
) {
  let n = 0;
  for (const att of attachments) {
    n += 1;
    const path = `${clientId}/comwel/${faxId}/${n}-${safeName(att.filename)}`;
    const { error: upErr } = await sb.storage.from("faxes").upload(path, att.bytes, {
      contentType: att.contentType || "application/octet-stream",
      upsert: true,
    });
    if (upErr) return false;
    const { error: rowErr } = await sb.from("fax_attachments").insert({
      fax_id: faxId,
      file_name: att.filename,
      file_path: path,
      content_type: att.contentType,
      size_bytes: att.bytes.length,
    });
    if (rowErr) return false;
    if (n === 1) {
      const { error: updErr } = await sb.from("faxes").update({
        file_path: path,
        file_name: att.filename,
        size_bytes: att.bytes.length,
      }).eq("id", faxId);
      if (updErr) return false;
    }
  }
  return true;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  const url = Deno.env.get("SUPABASE_URL") || "";
  const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  const anon = Deno.env.get("SUPABASE_ANON_KEY") || "";
  if (!url || !service) return json({ error: "서버 설정이 없어요" }, 500);

  const cronSecret = Deno.env.get("ERP_FORWARD_CRON_SECRET") || "";
  const cronHeader = req.headers.get("x-erp-forward-cron") || "";
  let userId = "";
  if (!cronAuthorizedSafe(cronSecret, cronHeader)) {
    const auth = req.headers.get("Authorization") || "";
    const userClient = createClient(url, anon || service, {
      global: { headers: { Authorization: auth } },
    });
    const { data: userData } = await userClient.auth.getUser();
    userId = userData?.user?.id || "";
  }
  const gate = captureAuthResult({ cronSecret, cronHeader, userId });
  if (!gate.ok) return json({ error: gate.error }, gate.status);

  const sb = createClient(url, service);
  const { data: accounts, error: accErr } = await sb
    .from("mail_accounts")
    .select("id,client_id,host,username,password,active")
    .eq("active", true);
  if (accErr) {
    console.log(JSON.stringify(safeMailLog("account_read_failed")));
    return json({ error: "메일 계정 설정을 읽지 못했어요" }, 500);
  }

  let saved = 0;
  let skipped = 0;
  const startedAt = Date.now();
  const deadlineMs = startedAt + CAPTURE_WALL_MS;
  const usable = (accounts || []).filter((a: { username?: string; password?: string; client_id?: string }) => a?.username && a?.password && a?.client_id);
  usable.sort((a: { id: string }, b: { id: string }) => String(a.id).localeCompare(String(b.id)));
  if (!usable.length) return json({ ok: true, saved, skipped, mailboxes: 0 });

  const knownByAccount = new Map<string, Set<string>>();
  async function knownUidls(accountId: string) {
    const cached = knownByAccount.get(accountId);
    if (cached) return cached;
    const known = new Set<string>();
    for (let from = 0; from < 20000; from += 1000) {
      const { data: seenRows } = await sb
        .from("comwel_mail_seen")
        .select("uidl")
        .eq("account_id", accountId)
        .range(from, from + 999);
      for (const row of seenRows || []) known.add(row.uidl);
      if (!seenRows || seenRows.length < 1000) break;
    }
    knownByAccount.set(accountId, known);
    return known;
  }

  async function processItems(acc: { id: string; client_id: string }, items: { uidl: string; raw: string; comwel: boolean }[], known: Set<string>) {
    for (const msg of items) {
      if (Date.now() >= deadlineMs) break;
      if (!msg.comwel) {
        if (shouldRecordSeen({ isComwel: false, saved: false, attachmentsSaved: false })) {
          await sb.from("comwel_mail_seen").upsert({
            account_id: String(acc.id),
            uidl: msg.uidl,
          });
          known.add(msg.uidl);
        }
        skipped += 1;
        continue;
      }
      const parsed = parseRfc822(msg.raw);
      if (!parsed.comwel) {
        skipped += 1;
        continue;
      }

      const receivedAt = parsed.date && !Number.isNaN(Date.parse(parsed.date))
        ? new Date(parsed.date).toISOString()
        : new Date().toISOString();

      const { data: dup } = await sb
        .from("faxes")
        .select("id")
        .eq("client_id", acc.client_id)
        .eq("mail_uidl", msg.uidl)
        .maybeSingle();

      let faxId = dup?.id || "";
      let rowSaved = Boolean(faxId);
      if (!faxId) {
        const first = parsed.attachments[0];
        const { data: inserted, error: insErr } = await sb.from("faxes").insert({
          client_id: acc.client_id,
          kind: "comwel",
          title: parsed.subject || "(제목 없음)",
          from_number: parsed.fromEmail || "",
          mail_from: parsed.fromEmail || "",
          mail_subject: parsed.subject || "",
          mail_body: parsed.bodyText || "",
          mail_uidl: msg.uidl,
          file_name: first ? first.filename : null,
          size_bytes: first ? first.bytes.length : 0,
          source: "agent",
          folder: "inbox",
          received_at: receivedAt,
        }).select("id").maybeSingle();
        if (insErr || !inserted?.id) {
          console.log(JSON.stringify(safeMailLog("insert_failed", { account_id: String(acc.id) })));
          continue;
        }
        faxId = inserted.id;
        rowSaved = true;
      }

      const { data: existingAtt } = await sb
        .from("fax_attachments")
        .select("id")
        .eq("fax_id", faxId);
      let already = (existingAtt || []).length;
      if (already > 0 && already < parsed.attachments.length) {
        await sb.from("fax_attachments").delete().eq("fax_id", faxId);
        already = 0;
      }
      let attachmentsSaved = parsed.attachments.length === 0 || already >= parsed.attachments.length;
      if (!attachmentsSaved) {
        attachmentsSaved = await saveAttachments(sb, String(acc.client_id), String(faxId), parsed.attachments);
      }

      if (shouldRecordSeen({ isComwel: true, saved: rowSaved, attachmentsSaved })) {
        await sb.from("comwel_mail_seen").upsert({
          account_id: String(acc.id),
          uidl: msg.uidl,
        });
        known.add(msg.uidl);
        saved += 1;
        console.log(JSON.stringify(safeMailLog("saved", {
          account_id: String(acc.id),
          attachment_count: parsed.attachments.length,
        })));
      } else {
        console.log(JSON.stringify(safeMailLog("save_incomplete", { account_id: String(acc.id), reason: "retry" })));
      }
    }
  }

  let fullFetched = 0;
  let headersChecked = 0;
  let pending = 0;
  let stoppedEarly = false;
  let scanned = 0;

  const newestOrder = rotateAccounts(usable, startedAt);
  for (let i = 0; i < newestOrder.length; i++) {
    const acc = newestOrder[i];
    if (Date.now() >= deadlineMs) {
      stoppedEarly = true;
      break;
    }
    const budgetLeft = CAPTURE_NEWEST_HEADER_TOTAL - headersChecked;
    const boxesLeft = newestOrder.length - i;
    const headerLimit = Math.min(CAPTURE_NEWEST_HEADER_LIMIT, Math.max(1, Math.floor(budgetLeft / boxesLeft)));
    if (budgetLeft <= 0) {
      stoppedEarly = true;
      break;
    }
    const known = await knownUidls(String(acc.id));
    try {
      const scan = await pop3ScanMailbox({
        host: pop3Host(acc.host),
        username: acc.username,
        password: acc.password,
        knownUidls: known,
        headerLimit,
        fullLimit: Math.max(0, CAPTURE_FULL_LIMIT - fullFetched),
        deadlineMs,
        order: "newest",
        isComwelHeaders: isComwelHeaderBlock,
      });
      scanned += 1;
      pending += scan.pending;
      fullFetched += scan.fullFetched;
      headersChecked += scan.headersChecked;
      if (scan.stoppedEarly) stoppedEarly = true;
      await processItems(acc, scan.items, known);
    } catch (_) {
      console.log(JSON.stringify(safeMailLog("pop3_failed", { account_id: String(acc.id), reason: "connect" })));
    }
  }

  if (shouldRunBacklog({ startedAt, nowMs: Date.now(), fullFetched })) {
    const acc = pickRoundRobinAccount(usable, startedAt);
    if (acc) {
      const known = await knownUidls(String(acc.id));
      try {
        const scan = await pop3ScanMailbox({
          host: pop3Host(acc.host),
          username: acc.username,
          password: acc.password,
          knownUidls: known,
          headerLimit: CAPTURE_HEADER_LIMIT,
          fullLimit: Math.max(0, CAPTURE_FULL_LIMIT - fullFetched),
          deadlineMs,
          order: "oldest",
          isComwelHeaders: isComwelHeaderBlock,
        });
        pending += scan.pending;
        fullFetched += scan.fullFetched;
        if (scan.stoppedEarly) stoppedEarly = true;
        await processItems(acc, scan.items, known);
      } catch (_) {
        console.log(JSON.stringify(safeMailLog("pop3_failed", { account_id: String(acc.id), reason: "backlog" })));
      }
    }
  }

  return json({
    ok: true,
    saved,
    skipped,
    mailboxes: scanned,
    pending,
    stopped_early: stoppedEarly,
  });
});

function cronAuthorizedSafe(secret: string, header: string) {
  return Boolean(secret) && header === secret;
}
