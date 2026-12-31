// ERP에서 재해자에 붙은 담당자 이름을 새 팩스의 검색어에 넣는다.
// 팩스 수집과 ERP 전송은 호출하지 않는다. 창구가 없거나 실패하면 조용히 다음에 다시 한다.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { resolveIntakeUrl } from "../_shared/erp-forward.js";
import { ERP_TIMEOUT_MS, syncStaffKeywords } from "../_shared/fax-staff.js";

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

const FAX_COLUMNS = "id,client_id,keyword,title,title_auto,title_learned,received_at,folder";
const FAX_COLUMNS_STAFF = FAX_COLUMNS + ",staff_name,staff_name_manual,keyword_manual";
const FAX_COLUMNS_TITLE_MANUAL = FAX_COLUMNS_STAFF + ",title_manual";
const BUCHEON_CLIENT_NAME = "공정노무법인 부천지사";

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
  let lockToken = "";
  // title_manual 칸(마이그레이션)이 있는지. getFaxes 가 그 칸을 읽으면 true.
  let titleManualReady = false;

  try {
    const result = await syncStaffKeywords({
      secret,
      intakeUrl,
      nowMs: () => Date.now(),
      nowIso: () => new Date().toISOString(),
      log: (entry: unknown) => console.log(JSON.stringify(entry)),
      warn: (entry: unknown) => console.warn(JSON.stringify(entry)),
      isHoliday: async (day: string) => {
        const { data, error } = await sb.from("mps_holidays").select("day").eq("day", day).eq("confirmed", true).maybeSingle();
        if (error) return { error };
        return { holiday: Boolean(data) };
      },
      acquireLock: async (nowIso: string, staleIso: string) => {
        // 비어 있거나 오래된 잠금만 바꾼다. 바뀐 행이 없으면 다른 실행이 돌고 있다.
        lockToken = nowIso;
        const { data, error } = await sb.from("fax_staff_sync")
          .update({ running_since: nowIso })
          .eq("id", "default")
          .or(`running_since.is.null,running_since.lt."${staleIso}"`)
          .select("id");
        if (error) return { error };
        if (data && data.length) return { acquired: true };
        // 체크포인트 행이 아직 없으면 잠글 것이 없다. 아래 로직이 체크포인트를 만든다.
        const row = await sb.from("fax_staff_sync").select("id").eq("id", "default").maybeSingle();
        if (row.error) return { error: row.error };
        return { acquired: !row.data };
      },
      releaseLock: async () => {
        const { error } = await sb.from("fax_staff_sync")
          .update({ running_since: null })
          .eq("id", "default")
          .eq("running_since", lockToken);
        return { error };
      },
      getCheckpoint: async () => {
        const { data, error } = await sb.from("fax_staff_sync")
          .select("since,cutoff,erp_lookback_days,backoff_until,scan_cursor,scan_mode,last_recheck_at")
          .eq("id", "default").maybeSingle();
        if (error || !data) return null;
        return {
          since: data.since, cutoff: data.cutoff, erp_lookback_days: data.erp_lookback_days,
          backoff_until: data.backoff_until, scan_cursor: data.scan_cursor, scan_mode: data.scan_mode,
          last_recheck_at: data.last_recheck_at,
        };
      },
      saveCheckpoint: async (row: { since: string; cutoff: string }) => {
        // 잠금(running_since)을 건드리지 않도록 있는 행은 update 만 한다.
        const upd = await sb.from("fax_staff_sync")
          .update({ since: row.since, cutoff: row.cutoff, updated_at: new Date().toISOString() })
          .eq("id", "default")
          .select("id");
        if (upd.error) return { error: upd.error };
        if (upd.data && upd.data.length) return { error: null };
        const { error } = await sb.from("fax_staff_sync").insert({ id: "default", since: row.since, cutoff: row.cutoff });
        return { error };
      },
      setBackoff: async (until: string) => {
        const { error } = await sb.from("fax_staff_sync").update({ backoff_until: until }).eq("id", "default");
        return { error };
      },
      saveRecheckAt: async (at: string) => {
        const { error } = await sb.from("fax_staff_sync").update({ last_recheck_at: at }).eq("id", "default");
        return { error };
      },
      saveScan: async (scan: { scan_cursor: string | null; scan_mode: string | null }) => {
        const { error } = await sb.from("fax_staff_sync")
          .update({ scan_cursor: scan.scan_cursor, scan_mode: scan.scan_mode })
          .eq("id", "default");
        return { error };
      },
      getBucheonId: async () => {
        const { data, error } = await sb.from("clients").select("id").eq("name", BUCHEON_CLIENT_NAME).maybeSingle();
        if (error || !data) return "";
        return String(data.id || "");
      },
      listCandidates: async (cutoff: string) => {
        const bucheon = await sb.from("clients").select("id").eq("name", BUCHEON_CLIENT_NAME).maybeSingle();
        const bucheonId = !bucheon.error && bucheon.data ? String(bucheon.data.id || "") : "";
        let cols: string = FAX_COLUMNS_STAFF;
        let filter = "keyword.is.null,keyword.eq.,title.is.null,title.eq.";
        if (bucheonId) {
          filter += ",and(client_id.eq." + bucheonId + ",staff_name_manual.eq.false,or(staff_name.is.null,staff_name.eq.))";
        }
        let { data, error } = await sb.from("faxes")
          .select(cols)
          .gte("received_at", cutoff)
          .neq("folder", "trash")
          .or(filter)
          .order("received_at", { ascending: true })
          .limit(500);
        if (error) {
          // 담당자 칸 마이그레이션 전이면 예전 조건으로만 본다.
          cols = FAX_COLUMNS;
          ({ data, error } = await sb.from("faxes")
            .select(cols)
            .gte("received_at", cutoff)
            .neq("folder", "trash")
            .or("keyword.is.null,keyword.eq.,title.is.null,title.eq.")
            .order("received_at", { ascending: true })
            .limit(500));
        }
        if (error) return { error };
        const rows = ((data || []) as unknown) as Array<{ id: string }>;
        if (!rows.length) return { rows };
        const checks = await sb.from("fax_staff_checks").select("fax_id,first_checked_at,last_checked_at,erp_match,erp_doc_kind,erp_staff_empty,erp_answered_at").in("fax_id", rows.map((r: { id: string }) => r.id));
        if (checks.error) return { error: checks.error };
        const byId = new Map((checks.data || []).map((c: { fax_id: string }) => [String(c.fax_id), c]));
        return {
          rows: rows.map((r: { id: string }) => {
            const c = byId.get(String(r.id));
            const a = c as { first_checked_at?: string; last_checked_at?: string | null; erp_match?: string | null; erp_doc_kind?: string | null; erp_staff_empty?: boolean | null; erp_answered_at?: string | null } | undefined;
            return {
              ...r,
              first_checked_at: a?.first_checked_at || null,
              last_checked_at: a?.last_checked_at || null,
              erp_match: a?.erp_match || null,
              erp_doc_kind: a?.erp_doc_kind || null,
              erp_staff_empty: a?.erp_staff_empty ?? null,
              erp_answered_at: a?.erp_answered_at || null,
            };
          }),
        };
      },
      getResults: async (target: string, signature: string) => {
        const res = await fetch(target, {
          method: "GET",
          headers: { "X-MPS-Signature": signature },
          signal: AbortSignal.timeout(ERP_TIMEOUT_MS),
        });
        let body = null;
        try { body = await res.json(); } catch (_) { body = null; }
        return { ok: res.ok, status: res.status, body };
      },
      getFaxes: async (ids: string[]) => {
        const manual = await sb.from("faxes").select(FAX_COLUMNS_TITLE_MANUAL).in("id", ids);
        if (!manual.error) {
          titleManualReady = true;
          return { rows: manual.data || [] };
        }
        const staff = await sb.from("faxes").select(FAX_COLUMNS_STAFF).in("id", ids);
        if (!staff.error) return { rows: staff.data || [] };
        const { data, error } = await sb.from("faxes").select(FAX_COLUMNS).in("id", ids);
        return error ? { error } : { rows: data || [] };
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
        const { error } = await sb.from("faxes").update({ title_learned: true }).eq("id", id).neq("folder", "trash");
        return { error };
      },
      savePattern: async (docKind: string, suffix: string) => {
        const cur = await sb.from("title_patterns").select("count").eq("doc_kind", docKind).eq("suffix", suffix).maybeSingle();
        if (cur.error) return { error: cur.error };
        const count = (cur.data?.count || 0) + 1;
        const { error } = await sb.from("title_patterns").upsert({ doc_kind: docKind, suffix, count });
        return { error };
      },
      saveKeyword: async (id: string, patch: { keyword: string }, opt?: { bucheon?: boolean }) => {
        let query = sb.from("faxes").update(patch).eq("id", id).neq("folder", "trash").or("keyword.is.null,keyword.eq.");
        if (opt && opt.bucheon) query = query.eq("keyword_manual", false);
        const { error } = await query;
        return { error };
      },
      saveStaffName: async (id: string, patch: { staff_name: string }) => {
        const { error } = await sb.from("faxes")
          .update(patch)
          .eq("id", id)
          .neq("folder", "trash")
          .eq("staff_name_manual", false)
          .or("staff_name.is.null,staff_name.eq.");
        return { error };
      },
      get titleManualReady() { return titleManualReady; },
      // 부천 문서명. 읽은 문서명과 지금 문서명이 같을 때만 바꾼다. 직원이 고친 문서명(title_manual)은 바꾸지 않는다.
      saveBucheonTitle: async (
        id: string,
        patch: { title: string; title_auto: boolean },
        previous: string,
        opt?: { manualColumn?: boolean },
      ) => {
        let query = sb.from("faxes").update(patch).eq("id", id).neq("folder", "trash");
        if (previous) {
          if (!opt || !opt.manualColumn) return { error: null };
          query = query.eq("title", previous).eq("title_auto", true).eq("title_manual", false);
        } else {
          query = query.or("title.is.null,title.eq.");
          if (opt && opt.manualColumn) query = query.eq("title_manual", false);
        }
        const { error } = await query;
        return { error };
      },
      saveTitle: async (id: string, patch: { title: string; title_auto: boolean }) => {
        const { error } = await sb.from("faxes").update(patch).eq("id", id).neq("folder", "trash").or("title.is.null,title.eq.");
        return { error };
      },
      saveErpAnswers: async (rows: { fax_id: string; erp_match: string; erp_doc_kind: string; erp_staff_empty: boolean }[]) => {
        // 확인 기록 행은 markChecked 가 먼저 만든다. ERP 답만 갱신한다.
        const at = new Date().toISOString();
        for (const row of rows) {
          const { error } = await sb.from("fax_staff_checks").update({
            erp_match: row.erp_match, erp_doc_kind: row.erp_doc_kind, erp_staff_empty: row.erp_staff_empty, erp_answered_at: at,
          }).eq("fax_id", row.fax_id);
          if (error) return { error };
        }
        return { error: null };
      },
      // 문서명 이름으로 담당자 찾기. 기록 칸이 없으면 조회하지 않는다.
      listTitleNameCandidates: async (cutoff: string) => {
        const cols = "id,client_id,keyword,title,title_auto,title_manual,received_at,folder,staff_name,staff_name_manual,keyword_manual";
        const { data, error } = await sb.from("faxes")
          .select(cols)
          .gte("received_at", cutoff)
          .neq("folder", "trash")
          .not("title", "is", null)
          .neq("title", "")
          .or("keyword.is.null,keyword.eq.,staff_name.is.null,staff_name.eq.")
          .order("received_at", { ascending: true })
          .limit(500);
        if (error) return { error };
        const rows = ((data || []) as unknown) as Array<{ id: string }>;
        if (!rows.length) return { rows: [] };
        const checks = await sb.from("fax_staff_checks")
          .select("fax_id,first_checked_at,erp_match,erp_doc_kind,title_name_lookup_at")
          .in("fax_id", rows.map((r: { id: string }) => r.id));
        if (checks.error) return { error: checks.error };
        const byId = new Map((checks.data || []).map((c: { fax_id: string }) => [String(c.fax_id), c]));
        return {
          rows: rows.map((r: { id: string }) => {
            const a = byId.get(String(r.id)) as { first_checked_at?: string | null; erp_match?: string | null; erp_doc_kind?: string | null; title_name_lookup_at?: string | null } | undefined;
            return {
              ...r,
              first_checked_at: a?.first_checked_at || null,
              erp_match: a?.erp_match || null,
              erp_doc_kind: a?.erp_doc_kind || null,
              title_name_lookup_at: a?.title_name_lookup_at || null,
            };
          }),
        };
      },
      lookupVictims: async (target: string, signature: string) => {
        const res = await fetch(target, {
          method: "GET",
          headers: { "X-MPS-Signature": signature },
          signal: AbortSignal.timeout(ERP_TIMEOUT_MS),
        });
        let body = null;
        try { body = await res.json(); } catch (_) { body = null; }
        return { ok: res.ok, status: res.status, body };
      },
      markTitleNameLookedUp: async (id: string, at: string) => {
        const ins = await sb.from("fax_staff_checks").upsert(
          [{ fax_id: id, first_checked_at: at }],
          { onConflict: "fax_id", ignoreDuplicates: true },
        );
        if (ins.error) return { error: ins.error };
        const { error } = await sb.from("fax_staff_checks").update({ title_name_lookup_at: at }).eq("fax_id", id);
        return { error };
      },
      getTitleNameLookupState: async () => {
        const { data, error } = await sb.from("fax_staff_sync").select("title_name_lookup_missing_until").eq("id", "default").maybeSingle();
        if (error) return { missing: true };
        const until = data?.title_name_lookup_missing_until ? Date.parse(String(data.title_name_lookup_missing_until)) : NaN;
        return { missing: Number.isFinite(until) && until > Date.now() };
      },
      saveTitleNameLookupMissing: async (until: string) => {
        const { error } = await sb.from("fax_staff_sync").update({ title_name_lookup_missing_until: until }).eq("id", "default");
        return { error };
      },
      markChecked: async (ids: string[], at: string) => {
        // 처음 조회 시각(24시간 규칙)은 처음 한 번만 남기고, 마지막 확인 시각은 매번 갱신한다.
        const ins = await sb.from("fax_staff_checks").upsert(
          ids.map((id) => ({ fax_id: id, first_checked_at: at })),
          { onConflict: "fax_id", ignoreDuplicates: true },
        );
        if (ins.error) return { error: ins.error };
        const { error } = await sb.from("fax_staff_checks").update({ last_checked_at: at }).in("fax_id", ids);
        return { error };
      },
    });
    return json(result);
  } catch (_) {
    console.warn(JSON.stringify({ event: "fax_staff_sync", warn: "error" }));
    if (lockToken) {
      try {
        await sb.from("fax_staff_sync").update({ running_since: null }).eq("id", "default").eq("running_since", lockToken);
      } catch (_) { /* 오래된 잠금은 다음 실행이 푼다 */ }
    }
    return json({ ok: true, skipped: "error", updated: 0 });
  }
});

