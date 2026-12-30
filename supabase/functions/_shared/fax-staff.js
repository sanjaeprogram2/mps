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

export const OWNER_TITLE_KINDS = ["자격이력", "일용근로", "특진요구서"];

export function shortBranch(name) {
  const s = String(name || "").trim();
  const m = s.match(/(\S+지사)/);
  return m ? m[1] : s;
}

export function isOwnerTitleKind(docKind) {
  const kind = String(docKind || "");
  return OWNER_TITLE_KINDS.some((k) => kind.includes(k));
}

export function displayVictimName(item, faxBranch) {
  const name = String(item?.victim_name || "").trim();
  if (!name) return "";
  const victim = shortBranch(item?.victim_branch);
  const fax = shortBranch(faxBranch);
  if (victim && fax && victim !== fax) return `${name}(${victim})`;
  return name;
}

export function titleSuffix(title, victimName) {
  let s = String(title || "").trim();
  const name = String(victimName || "").trim();
  if (name) s = s.split(name).join(" ");
  s = s.replace(/\([^)]*지사\)/g, " ");
  s = s.replace(/\s*\d+\s*$/, "");
  return s.replace(/\s+/g, " ").trim();
}

export function bestSuffix(patterns, docKind) {
  const kind = String(docKind || "");
  const rows = (patterns || []).filter((p) => p && p.doc_kind === kind && p.suffix);
  rows.sort((a, b) => (b.count || 0) - (a.count || 0) || String(a.suffix).localeCompare(String(b.suffix)));
  return rows[0] ? rows[0].suffix : "";
}

export function buildFaxTitle(item, faxBranch, patterns) {
  const suggestion = String(item?.title_suggestion || "").trim();
  if (isOwnerTitleKind(item?.doc_kind) && suggestion) return suggestion;
  const name = displayVictimName(item, faxBranch);
  const learned = bestSuffix(patterns, item?.doc_kind);
  if (name && learned) return `${name} ${learned}`;
  if (suggestion) return suggestion;
  const kind = String(item?.doc_kind || "").trim();
  if (name && kind) return `${name} ${kind}`;
  return "";
}

export function titlePatch(fax, title) {
  const next = String(title || "").trim();
  const current = String(fax?.title || "").trim();
  if (!next || current) return null;
  return { title: next, title_auto: true };
}

export function keywordPatch(fax, staffName) {
  const staff = String(staffName || "").trim();
  const current = String(fax?.keyword || "").trim();
  if (!staff || current) return null;
  return { keyword: staff };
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
  const faxById = new Map();
  for (const item of items) {
    if (!item || item.match !== "matched" || !item.mps_doc_id) continue;
    const fax = await deps.getFax(String(item.mps_doc_id));
    if (!fax) {
      missing = true;
      continue;
    }
    faxById.set(String(item.mps_doc_id), fax);
  }

  let patterns = deps.loadPatterns ? await deps.loadPatterns() : [];
  if (deps.savePattern) {
    for (const item of items) {
      const fax = faxById.get(String(item.mps_doc_id || ""));
      if (!fax || fax.title_auto || fax.title_learned) continue;
      const title = String(fax.title || "").trim();
      const kind = String(item.doc_kind || "").trim();
      if (!title || !kind || isOwnerTitleKind(kind)) continue;
      const suffix = titleSuffix(title, item.victim_name);
      if (!suffix) continue;
      const found = patterns.find((p) => p.doc_kind === kind && p.suffix === suffix);
      if (found) found.count = (found.count || 0) + 1;
      else patterns.push({ doc_kind: kind, suffix, count: 1 });
      await deps.savePattern(kind, suffix);
      if (deps.markLearned) await deps.markLearned(fax.id);

    }
  }

  for (const item of items) {
    if (!item || item.match !== "matched" || !item.mps_doc_id) continue;
    const fax = faxById.get(String(item.mps_doc_id));
    if (!fax) continue;
    if (!faxIsNewEnough(fax, checkpoint.cutoff)) continue;
    const patch = {};
    const keyPatch = shouldApplyStaff(item) ? keywordPatch(fax, item.staff_name) : null;
    if (keyPatch) Object.assign(patch, keyPatch);
    if (deps.saveTitle) {
      const branch = deps.getBranchName ? await deps.getBranchName(fax.client_id) : "";
      const title = buildFaxTitle(item, branch, patterns);
      const tPatch = titlePatch(fax, title);
      if (tPatch) Object.assign(patch, tPatch);
    }
    if (!patch.keyword && !patch.title) continue;
    if (patch.keyword && deps.saveKeyword) await deps.saveKeyword(fax.id, { keyword: patch.keyword });
    if (patch.title && deps.saveTitle) await deps.saveTitle(fax.id, { title: patch.title, title_auto: true });
    updated += 1;
  }

  if (!missing) {
    const next = nextCheckpoint(body, checkpoint.since);
    if (next !== checkpoint.since) await deps.saveCheckpoint({ since: next, cutoff: checkpoint.cutoff });
  }
  return { ok: true, skipped: "", updated, held: missing };
}
