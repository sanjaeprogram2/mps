/** ERP 매칭 결과로 새 팩스의 검색어에 담당자 이름을 넣는다. 예전 팩스는 건드리지 않는다. */

import { signRawBody } from "./erp-forward.js";

export const STAFF_RESULT_LIMIT = 200;
export const STAFF_RESULTS_PATH = "/api/intake/v1/fax/results";

export function resultsQuery(since, limit = STAFF_RESULT_LIMIT) {
  const n = Math.max(1, Math.min(STAFF_RESULT_LIMIT, Number(limit) || STAFF_RESULT_LIMIT));
  return `since=${since}&limit=${n}`;
}

export function resultsUrl(intakeUrl, since, limit = STAFF_RESULT_LIMIT) {
  const base = String(intakeUrl || "").replace(/\/api\/intake\/v1\/fax\/?$/, "").replace(/\/$/, "");
  return `${base}${STAFF_RESULTS_PATH}?${resultsQuery(since, limit)}`;
}

export async function signResultsQuery(secret, timestamp, since, limit = STAFF_RESULT_LIMIT) {
  const query = resultsQuery(since, limit);
  const signature = await signRawBody(secret, timestamp, new TextEncoder().encode(query));
  return { query, signature };
}

export function shouldApplyStaff(item) {
  if (!item || item.match !== "matched") return false;
  const staff = String(item.staff_name || "").trim();
  const id = String(item.mps_doc_id || "").trim();
  return Boolean(staff && id);
}

export function faxIsNewEnough(fax, checkpointIso) {
  const received = Date.parse(fax?.received_at || "");
  const since = Date.parse(checkpointIso || "");
  if (!Number.isFinite(received) || !Number.isFinite(since)) return false;
  return received >= since;
}

export function keywordPatch(fax, staffName) {
  const staff = String(staffName || "").trim();
  const current = String(fax?.keyword || "").trim();
  if (!staff) return null;
  if (current === staff) return null;
  const patch = { keyword: staff };
  if (current && !String(fax?.keyword_prev || "").trim()) patch.keyword_prev = current;
  return patch;
}

export function nextCheckpoint(body, fallback) {
  const next = body && body.next_since ? String(body.next_since) : "";
  if (next && Number.isFinite(Date.parse(next))) return next;
  return fallback;
}

export async function syncStaffKeywords(deps) {
  const checkpoint = await deps.getCheckpoint();
  if (!checkpoint || !checkpoint.since || !checkpoint.cutoff) {
    const started = deps.nowIso();
    await deps.saveCheckpoint({ since: started, cutoff: started });
    return { ok: true, skipped: "checkpoint_started", updated: 0 };
  }
  if (!deps.secret || !deps.intakeUrl) {
    return { ok: true, skipped: "missing_config", updated: 0 };
  }

  const ts = Math.floor(deps.nowMs() / 1000);
  const signed = await signResultsQuery(deps.secret, ts, checkpoint.since, STAFF_RESULT_LIMIT);
  let http = 0;
  let body = null;
  try {
    const res = await deps.getResults(resultsUrl(deps.intakeUrl, checkpoint.since, STAFF_RESULT_LIMIT), signed.signature);
    http = res.status;
    if (!res.ok) return { ok: true, skipped: `http_${http || "error"}`, updated: 0 };
    body = res.body;
  } catch (_) {
    return { ok: true, skipped: "network", updated: 0 };
  }

  const items = Array.isArray(body?.items) ? body.items.slice(0, STAFF_RESULT_LIMIT) : [];
  let updated = 0;
  let missing = false;
  for (const item of items) {
    if (!shouldApplyStaff(item)) continue;
    const fax = await deps.getFax(String(item.mps_doc_id));
    if (!fax) {
      missing = true;
      continue;
    }
    if (!faxIsNewEnough(fax, checkpoint.cutoff)) continue;
    const patch = keywordPatch(fax, item.staff_name);
    if (!patch) continue;
    await deps.saveKeyword(fax.id, patch);
    updated += 1;
  }

  if (!missing) {
    const next = nextCheckpoint(body, checkpoint.since);
    if (next !== checkpoint.since) await deps.saveCheckpoint({ since: next, cutoff: checkpoint.cutoff });
  }
  return { ok: true, skipped: "", updated, held: missing };
}
