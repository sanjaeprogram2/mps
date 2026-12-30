// 새로 등록된 팩스 PDF를 공정ERP로 보낸다. 메일함(POP3)은 읽지 않는다.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import {
  FORWARD_BATCH,
  decodeFaxFileData,
  processForwardJob,
  readFaxPdf,
  resolveIntakeUrl,
  safeLog,
} from "../_shared/erp-forward.js";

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

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  const url = Deno.env.get("SUPABASE_URL") || "";
  const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  const anon = Deno.env.get("SUPABASE_ANON_KEY") || "";
  if (!url || !service) return json({ error: "서버 설정이 없어요" }, 500);

  const auth = req.headers.get("Authorization") || "";
  const cron = Deno.env.get("ERP_FORWARD_CRON_SECRET") || "";
  const cronHeader = req.headers.get("x-erp-forward-cron") || "";
  const isCron = Boolean(cron) && cronHeader === cron;

  if (!isCron) {
    const userClient = createClient(url, anon || service, {
      global: { headers: { Authorization: auth } },
    });
    const { data: userData } = await userClient.auth.getUser();
    const uid = userData?.user?.id;
    if (!uid) return json({ error: "로그인이 필요해요" }, 401);
    const admin = createClient(url, service);
    const { data: profile } = await admin.from("profiles").select("role").eq("id", uid).maybeSingle();
    if (!profile || profile.role !== "admin") return json({ error: "권한이 없어요" }, 403);
  }

  const sb = createClient(url, service);
  const secret = Deno.env.get("ERP_INTAKE_SECRET") || "";
  const intakeUrl = resolveIntakeUrl(Deno.env.get("ERP_INTAKE_URL") || "https://gjsupport.xyz");

  const { data: due, error } = await sb
    .from("erp_forward_queue")
    .select("fax_id,client_id,status,attempts,next_retry_at")
    .in("status", ["pending", "failed"])
    .lt("attempts", 8)
    .lte("next_retry_at", new Date().toISOString())
    .order("next_retry_at")
    .limit(FORWARD_BATCH);

  if (error) {
    console.log(JSON.stringify(safeLog("queue_read_failed")));
    return json({ error: "전송 대기열을 읽지 못했어요. 데이터베이스 설정을 확인해 주세요." }, 500);
  }

  const summary = { sent: 0, retry: 0, hold: 0, skip: 0, wait: 0 };
  for (const job of due || []) {
    const result = await processForwardJob(job, {
      secret,
      intakeUrl,
      getSetting: async (clientId: string) => {
        const { data } = await sb.from("erp_forward_settings").select("enabled,enabled_at").eq("client_id", clientId).maybeSingle();
        return data;
      },
      alreadySent: async (faxId: string) => {
        const { data } = await sb.from("erp_forward_queue").select("status").eq("fax_id", faxId).maybeSingle();
        return data?.status === "sent";
      },
      getFax: async (faxId: string) => {
        const full = await sb.from("faxes").select("id,client_id,kind,from_number,title,keyword,file_name,file_path,received_at,mail_from,mail_subject,mail_body").eq("id", faxId).maybeSingle();
        if (!full.error) return full.data;
        const basic = await sb.from("faxes").select("id,client_id,kind,from_number,title,keyword,file_name,file_path,received_at").eq("id", faxId).maybeSingle();
        return basic.data;
      },
      getAttachments: async (fax: { id: string; file_path?: string; file_name?: string }) => {
        const listed = await sb.from("fax_attachments").select("file_name,file_path,content_type").eq("fax_id", fax.id);
        const rows = listed.error ? [] : listed.data;
        const list = rows && rows.length ? rows : (fax.file_path ? [{ file_name: fax.file_name || "attach.bin", file_path: fax.file_path, content_type: "application/octet-stream" }] : []);
        const out = [];
        for (const row of list) {
          const { data, error: dlErr } = await sb.storage.from("faxes").download(row.file_path);
          if (dlErr || !data) throw new Error("download");
          out.push({
            filename: row.file_name,
            contentType: row.content_type || "application/octet-stream",
            bytes: new Uint8Array(await data.arrayBuffer()),
          });
        }
        if (!out.length) {
          const { data: stored } = await sb.from("faxes").select("file_data,file_name").eq("id", fax.id).maybeSingle();
          if (stored?.file_data) {
            out.push({
              filename: stored.file_name || "attach.bin",
              contentType: "application/octet-stream",
              bytes: decodeFaxFileData(stored.file_data),
            });
          }
        }
        return out;
      },
      getPdf: async (fax: { id: string; file_path?: string }) => {
        const { data: row } = await sb.from("faxes").select("file_data,file_path,file_name").eq("id", fax.id).maybeSingle();
        return readFaxPdf({
          id: fax.id,
          file_data: row?.file_data,
          file_path: row?.file_path || fax.file_path,
        }, {
          download: async (path: string) => {
            const { data, error: dlErr } = await sb.storage.from("faxes").download(path);
            if (dlErr || !data) throw new Error("download");
            return new Uint8Array(await data.arrayBuffer());
          },
          listAttachments: async (faxId: string) => {
            const listed = await sb.from("fax_attachments").select("file_name,file_path,content_type").eq("fax_id", faxId);
            return listed.error ? [] : (listed.data || []);
          },
        });
      },
      getBranchName: async (clientId: string) => {
        const { data } = await sb.from("clients").select("name").eq("id", clientId).maybeSingle();
        return data?.name || "";
      },
      postErp: async (target: string, signed: { contentType: string; signature: string; body: Uint8Array }) => {
        const res = await fetch(target, {
          method: "POST",
          headers: {
            "Content-Type": signed.contentType,
            "X-MPS-Signature": signed.signature,
          },
          body: signed.body,
        });
        return { ok: res.ok, status: res.status };
      },
      markSent: async (faxId: string) => {
        await sb.from("erp_forward_queue").update({
          status: "sent",
          sent_at: new Date().toISOString(),
          last_error: null,
        }).eq("fax_id", faxId);
      },
      markRetry: async (faxId: string, attempts: number, next: string, err: string, status = "pending") => {
        await sb.from("erp_forward_queue").update({
          status,
          attempts,
          next_retry_at: next,
          last_error: err,
        }).eq("fax_id", faxId);
      },
      markSkipped: async (faxId: string, reason: string) => {
        await sb.from("erp_forward_queue").update({
          status: "skipped",
          last_error: reason,
        }).eq("fax_id", faxId);
      },
    });
    console.log(JSON.stringify(result.log));
    if (result.action === "sent") summary.sent += 1;
    else if (result.action === "retry") summary.retry += 1;
    else if (result.action === "hold") summary.hold += 1;
    else if (result.action === "skip") summary.skip += 1;
    else summary.wait += 1;
  }

  return json({ ok: true, ...summary });
});
