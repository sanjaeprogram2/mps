// ERP에서 재해자에 붙은 담당자 이름을 새 팩스의 검색어에 넣는다.
// 팩스 수집과 ERP 전송은 호출하지 않는다. 창구가 없거나 실패하면 조용히 다음에 다시 한다.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { resolveIntakeUrl } from "../_shared/erp-forward.js";
import { syncStaffKeywords } from "../_shared/fax-staff.js";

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

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  const url = Deno.env.get("SUPABASE_URL") || "";
  const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  const anon = Deno.env.get("SUPABASE_ANON_KEY") || "";
  if (!url || !service) return json({ error: "서버 설정이 없어요" }, 500);

  const cron = Deno.env.get("ERP_FORWARD_CRON_SECRET") || "";
  const cronHeader = req.headers.get("x-erp-forward-cron") || "";
  const isCron = Boolean(cron) && cronHeader === cron;
  if (!isCron) {
    const auth = req.headers.get("Authorization") || "";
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

  try {
    const result = await syncStaffKeywords({
      secret,
      intakeUrl,
      nowMs: () => Date.now(),
      nowIso: () => new Date().toISOString(),
      getCheckpoint: async () => {
        const { data, error } = await sb.from("fax_staff_sync").select("since,cutoff").eq("id", "default").maybeSingle();
        if (error || !data) return null;
        return { since: data.since, cutoff: data.cutoff };
      },
      saveCheckpoint: async (row: { since: string; cutoff: string }) => {
        await sb.from("fax_staff_sync").upsert({
          id: "default",
          since: row.since,
          cutoff: row.cutoff,
          updated_at: new Date().toISOString(),
        });
      },
      getResults: async (target: string, signature: string) => {
        const res = await fetch(target, {
          method: "GET",
          headers: { "X-MPS-Signature": signature },
        });
        let body = null;
        try { body = await res.json(); } catch (_) { body = null; }
        return { ok: res.ok, status: res.status, body };
      },
      getFax: async (id: string) => {
        const full = await sb.from("faxes").select("id,client_id,keyword,title,title_auto,title_learned,received_at").eq("id", id).maybeSingle();
        if (!full.error) return full.data;
        const basic = await sb.from("faxes").select("id,client_id,keyword,title,received_at").eq("id", id).maybeSingle();
        return basic.data;
      },
      getBranchName: async (clientId: string) => {
        if (!clientId) return "";
        const { data } = await sb.from("clients").select("name").eq("id", clientId).maybeSingle();
        return data?.name || "";
      },
      loadPatterns: async () => {
        const { data, error } = await sb.from("title_patterns").select("doc_kind,suffix,count");
        return error ? [] : (data || []);
      },
      markLearned: async (id: string) => {
        await sb.from("faxes").update({ title_learned: true }).eq("id", id);
      },
      savePattern: async (docKind: string, suffix: string) => {
        const { data } = await sb.from("title_patterns").select("count").eq("doc_kind", docKind).eq("suffix", suffix).maybeSingle();
        const count = (data?.count || 0) + 1;
        await sb.from("title_patterns").upsert({ doc_kind: docKind, suffix, count });
      },
      saveKeyword: async (id: string, patch: { keyword: string }) => {
        await sb.from("faxes").update(patch).eq("id", id).or("keyword.is.null,keyword.eq.");
      },
      saveTitle: async (id: string, patch: { title: string; title_auto: boolean }) => {
        await sb.from("faxes").update(patch).eq("id", id).or("title.is.null,title.eq.");
      },
    });
    console.log(JSON.stringify({ event: "fax_staff_sync", updated: result.updated || 0, skipped: result.skipped || "" }));
    return json(result);
  } catch (_) {
    console.log(JSON.stringify({ event: "fax_staff_sync", skipped: "error" }));
    return json({ ok: true, skipped: "error", updated: 0 });
  }
});
