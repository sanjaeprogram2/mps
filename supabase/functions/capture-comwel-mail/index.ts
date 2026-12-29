// 지사 팩스 메일함에서 comwel.or.kr 메일만 공단메일로 저장한다.
// 기존 fetch-fax-mail 의 POP3 팩스 처리는 호출하지 않고, 메일도 지우지 않는다.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { parseRfc822, safeMailLog } from "../_shared/comwel-mail.js";
import { pop3FetchMessages, pop3Host } from "../_shared/pop3s.js";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-background",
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

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  const url = Deno.env.get("SUPABASE_URL") || "";
  const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  const anon = Deno.env.get("SUPABASE_ANON_KEY") || "";
  if (!url || !service) return json({ error: "서버 설정이 없어요" }, 500);

  const auth = req.headers.get("Authorization") || "";
  const userClient = createClient(url, anon || service, {
    global: { headers: { Authorization: auth } },
  });
  const { data: userData } = await userClient.auth.getUser();
  if (!userData?.user?.id) return json({ error: "로그인이 필요해요" }, 401);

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
  for (const acc of accounts || []) {
    if (!acc?.username || !acc?.password || !acc?.client_id) continue;
    const { data: seenRows } = await sb
      .from("comwel_mail_seen")
      .select("uidl")
      .eq("account_id", String(acc.id));
    const known = (seenRows || []).map((r: { uidl: string }) => r.uidl);
    let messages: { uidl: string; raw: string }[] = [];
    try {
      messages = await pop3FetchMessages({
        host: pop3Host(acc.host),
        username: acc.username,
        password: acc.password,
        knownUidls: known,
      });
    } catch (_) {
      console.log(JSON.stringify(safeMailLog("pop3_failed", { account_id: String(acc.id), reason: "connect" })));
      continue;
    }

    for (const msg of messages) {
      const parsed = parseRfc822(msg.raw);
      await sb.from("comwel_mail_seen").upsert({
        account_id: String(acc.id),
        uidl: msg.uidl,
      });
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
      if (dup?.id) {
        skipped += 1;
        continue;
      }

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

      let n = 0;
      for (const att of parsed.attachments) {
        n += 1;
        const path = `${acc.client_id}/comwel/${inserted.id}/${n}-${safeName(att.filename)}`;
        const { error: upErr } = await sb.storage.from("faxes").upload(path, att.bytes, {
          contentType: att.contentType || "application/octet-stream",
          upsert: true,
        });
        if (upErr) continue;
        await sb.from("fax_attachments").insert({
          fax_id: inserted.id,
          file_name: att.filename,
          file_path: path,
          content_type: att.contentType,
          size_bytes: att.bytes.length,
        });
        if (n === 1) {
          await sb.from("faxes").update({ file_path: path, file_name: att.filename, size_bytes: att.bytes.length }).eq("id", inserted.id);
        }
      }
      saved += 1;
      console.log(JSON.stringify(safeMailLog("saved", {
        account_id: String(acc.id),
        attachment_count: parsed.attachments.length,
      })));
    }
  }

  return json({ ok: true, saved, skipped });
});
