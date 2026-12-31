/** ERP 매칭 결과로 새 팩스의 검색어에 담당자 이름을 넣는다. 예전 팩스는 건드리지 않는다. */

import { signRawBody } from "./erp-forward.js";

/** 한 번에 받는 ERP 결과 수. 예전 200보다 작게 둔다. */
export const STAFF_RESULT_LIMIT = 50;
/** ERP 결과 창구는 한 번에 최대 200건까지 준다. */
export const STAFF_RESULT_MAX = 200;
export const STAFF_RESULTS_PATH = "/api/intake/v1/fax/results";
/** ERP 호출 타임아웃(밀리초). */
export const ERP_TIMEOUT_MS = 5000;
/** ERP 가 since 를 받아 주는 최대 과거 기간(일). erp #329 는 2일. 소스가 7일로 늘리면 설정값만 바꾼다. */
export const DEFAULT_ERP_LOOKBACK_DAYS = 2;
/** 한도 경계에 걸리지 않도록 두는 여유(밀리초). */
export const LOOKBACK_MARGIN_MS = 60 * 60 * 1000;
/** 한 실행에서 ERP 를 부르는 기본 최대 횟수. */
export const MAX_ERP_CALLS_PER_RUN = 1;
/** 한 번도 조회하지 않은 후보가 이보다 많을 때(주말 뒤 등)만 한 실행에 여러 번 부른다. */
export const BACKLOG_THRESHOLD = 50;
export const BACKLOG_MAX_ERP_CALLS = 3;
/** 결과가 없던 후보를 다시 확인하기까지 두는 최소 간격. */
export const RECHECK_INTERVAL_MS = 15 * 60 * 1000;
/** ERP 타임아웃·오류 뒤 ERP 를 부르지 않는 시간. */
export const ERP_BACKOFF_MS = 10 * 60 * 1000;
/** 결과가 없는 팩스를 처음 조회한 뒤 이 시간이 지나면 대상에서 뺀다. */
export const GIVE_UP_AFTER_MS = 24 * 60 * 60 * 1000;
/** 잠금이 이보다 오래되면 죽은 실행으로 보고 새로 잡는다. */
export const LOCK_STALE_MS = 2 * 60 * 1000;
export const TRASH_FOLDER = "trash";

export function resultsQuery(since, limit = STAFF_RESULT_LIMIT) {
  const n = Math.max(1, Math.min(STAFF_RESULT_MAX, Number(limit) || STAFF_RESULT_LIMIT));
  // ERP 는 받은 쿼리스트링 그대로 서명을 검사한다. 그래서 인코딩한 문자열로 서명하고 같은 문자열을 보낸다.
  return `since=${encodeURIComponent(String(since ?? ""))}&limit=${n}`;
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

export function isTrash(fax) {
  return String(fax?.folder || "") === TRASH_FOLDER;
}

function isBlank(value) {
  return !String(value ?? "").trim();
}

/** KST 기준 날짜(YYYY-MM-DD)와 요일(0=일 … 6=토). */
export function kstDay(nowMs) {
  const d = new Date(nowMs + 9 * 60 * 60 * 1000);
  return { day: d.toISOString().slice(0, 10), weekday: d.getUTCDay() };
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

function iso(ms) {
  return new Date(ms).toISOString();
}

function failed(res) {
  return Boolean(res && res.error);
}

/**
 * 한 번 실행.
 * deps 가 돌려주는 저장 결과는 { error } 를 가질 수 있다. error 가 있으면 실패로 본다.
 */
export async function syncStaffKeywords(deps) {
  const log = deps.log || (() => {});
  const warn = deps.warn || (() => {});
  const nowMs = deps.nowMs();

  // 1. 주말·공휴일(KST)에는 잠금도 잡지 않고 끝낸다.
  const { day, weekday } = kstDay(nowMs);
  if (weekday === 0 || weekday === 6) {
    return { ok: true, skipped: "weekend", updated: 0 };
  }
  if (deps.isHoliday) {
    const holiday = await deps.isHoliday(day);
    if (holiday && holiday.error) {
      warn({ event: "fax_staff_sync", warn: "holiday_check_failed" });
      return { ok: true, skipped: "holiday_check_failed", updated: 0 };
    }
    if (holiday && holiday.holiday) {
      return { ok: true, skipped: "holiday", updated: 0 };
    }
  }

  // 2. 겹침 방지 잠금.
  let locked = false;
  if (deps.acquireLock) {
    const lock = await deps.acquireLock(iso(nowMs), iso(nowMs - LOCK_STALE_MS));
    if (failed(lock)) {
      warn({ event: "fax_staff_sync", warn: "lock_failed" });
      return { ok: true, skipped: "lock_failed", updated: 0 };
    }
    if (!lock || !lock.acquired) return { ok: true, skipped: "locked", updated: 0 };
    locked = true;
  }
  try {
    return await runLocked(deps, { log, warn, nowMs });
  } finally {
    if (locked && deps.releaseLock) {
      const rel = await deps.releaseLock();
      if (failed(rel)) warn({ event: "fax_staff_sync", warn: "unlock_failed" });
    }
  }
}

async function runLocked(deps, { log, warn, nowMs }) {
  const checkpoint = await deps.getCheckpoint();
  if (!checkpoint || !checkpoint.cutoff) {
    const started = deps.nowIso();
    const saved = await deps.saveCheckpoint({ since: started, cutoff: started });
    if (failed(saved)) warn({ event: "fax_staff_sync", warn: "checkpoint_save_failed" });
    return { ok: true, skipped: "checkpoint_started", updated: 0 };
  }
  const cutoff = checkpoint.cutoff;
  if (!deps.secret || !deps.intakeUrl) {
    return { ok: true, skipped: "missing_config", updated: 0 };
  }

  // 3. MPS DB 만 먼저 본다. 체크포인트(cutoff) 이후, 휴지통이 아닌, 검색어나 문서명이 빈 팩스.
  const listed = await deps.listCandidates(cutoff);
  if (failed(listed)) {
    warn({ event: "fax_staff_sync", warn: "candidate_read_failed" });
    return { ok: true, skipped: "candidate_read_failed", updated: 0 };
  }
  const giveUpBefore = nowMs - GIVE_UP_AFTER_MS;
  const candidates = [];
  let expired = 0;
  for (const fax of listed.rows || []) {
    if (!fax || isTrash(fax)) continue;
    if (!faxIsNewEnough(fax, cutoff)) continue;
    if (!isBlank(fax.keyword) && !isBlank(fax.title)) continue;
    const first = fax.first_checked_at ? Date.parse(fax.first_checked_at) : NaN;
    if (Number.isFinite(first) && first < giveUpBefore) {
      expired += 1;
      continue;
    }
    candidates.push(fax);
  }
  if (!candidates.length) {
    log({ event: "fax_staff_sync", candidates: 0, expired, erp_calls: 0, updated: 0 });
    return { ok: true, skipped: "no_candidates", updated: 0, candidates: 0, expired, erp_calls: 0 };
  }

  const lookbackDays = Number(checkpoint.erp_lookback_days) > 0
    ? Number(checkpoint.erp_lookback_days)
    : DEFAULT_ERP_LOOKBACK_DAYS;
  // ERP 가 실제로 돌려주는 가장 오래된 시각. 여유를 둔다.
  const floorMs = nowMs - lookbackDays * 24 * 60 * 60 * 1000 + LOOKBACK_MARGIN_MS;

  candidates.sort((a, b) => Date.parse(a.received_at) - Date.parse(b.received_at));
  const beyond = candidates.filter((f) => Date.parse(f.received_at) < floorMs).length;

  // 4. 이번에 ERP 에 물어볼 후보를 고른다.
  //    - 한 번도 조회하지 않은 후보(조회 가능한 구간 안)가 있으면 그것들만 본다. 새 팩스가 since 를 끌고 가지 않게.
  //    - 없으면 마지막 확인 뒤 15분이 지난 후보만 본다.
  //    - 둘 다 없으면 ERP 를 부르지 않는다.
  const lastCheckMs = (f) => {
    const last = f.last_checked_at ? Date.parse(f.last_checked_at) : NaN;
    if (Number.isFinite(last)) return last;
    const first = f.first_checked_at ? Date.parse(f.first_checked_at) : NaN;
    return Number.isFinite(first) ? first : NaN;
  };
  const inLookback = (f) => Date.parse(f.received_at) >= floorMs;
  const neverChecked = candidates.filter((f) => !Number.isFinite(lastCheckMs(f)) && inLookback(f));
  let mode = "";
  let focus = [];
  if (neverChecked.length) {
    mode = "new";
    focus = neverChecked;
  } else {
    const recheckBefore = nowMs - RECHECK_INTERVAL_MS;
    focus = candidates.filter((f) => {
      const last = lastCheckMs(f);
      return Number.isFinite(last) && last <= recheckBefore && inLookback(f);
    });
    if (focus.length) mode = "recheck";
  }
  if (!focus.length) {
    log({ event: "fax_staff_sync", candidates: candidates.length, expired, beyond_lookback: beyond, erp_calls: 0, updated: 0 });
    return {
      ok: true, skipped: "recheck_wait", updated: 0, candidates: candidates.length, expired,
      beyond_lookback: beyond, erp_calls: 0,
    };
  }

  // 5. 직전 ERP 타임아웃·오류 뒤 쉬는 시간이면 ERP 를 부르지 않는다.
  const backoffMs = checkpoint.backoff_until ? Date.parse(checkpoint.backoff_until) : NaN;
  if (Number.isFinite(backoffMs) && backoffMs > nowMs) {
    log({ event: "fax_staff_sync", candidates: candidates.length, due: focus.length, erp_calls: 0, updated: 0, skipped: "backoff" });
    return { ok: true, skipped: "backoff", updated: 0, candidates: candidates.length, due: focus.length, erp_calls: 0 };
  }

  const backoff = async () => {
    if (!deps.setBackoff) return;
    const r = await deps.setBackoff(iso(nowMs + ERP_BACKOFF_MS));
    if (failed(r)) warn({ event: "fax_staff_sync", warn: "backoff_save_failed" });
  };

  // since = 이번 호출로 확인할 후보 중 가장 오래된 수신 시각.
  // 지난 실행이 한 쪽만 보고 멈췄으면 그다음 쪽(scan_cursor)부터 이어서 본다.
  const oldestMs = Date.parse(focus[0].received_at);
  let sinceMs = Math.max(oldestMs, floorMs);
  const savedCursor = checkpoint.scan_cursor ? Date.parse(checkpoint.scan_cursor) : NaN;
  if (
    checkpoint.scan_mode === mode && Number.isFinite(savedCursor)
    && savedCursor > sinceMs && savedCursor <= nowMs
  ) {
    sinceMs = savedCursor;
  }

  // 한 번도 조회하지 않은 후보가 50건을 넘는 백로그일 때만 최대 3회.
  const maxCalls = neverChecked.length > BACKLOG_THRESHOLD ? BACKLOG_MAX_ERP_CALLS : MAX_ERP_CALLS_PER_RUN;

  const focusIds = new Set(focus.map((f) => String(f.id)));
  const seen = new Map(); // id -> ERP item
  const missing = new Set();
  let calls = 0;
  let complete = false; // 조회 구간을 끝까지 봤는지
  let cursor = iso(sinceMs);
  let nextCursor = "";

  while (calls < maxCalls) {
    const ts = Math.floor(deps.nowMs() / 1000);
    const signed = await signResultsQuery(deps.secret, ts, cursor, STAFF_RESULT_LIMIT);
    let res;
    calls += 1;
    try {
      res = await deps.getResults(resultsUrl(deps.intakeUrl, cursor, STAFF_RESULT_LIMIT), signed.signature);
    } catch (err) {
      const timeout = err && (err.name === "TimeoutError" || err.name === "AbortError");
      warn({ event: "fax_staff_sync", warn: timeout ? "erp_timeout" : "erp_network", erp_calls: calls });
      await backoff();
      return { ok: true, skipped: timeout ? "erp_timeout" : "network", updated: 0, erp_calls: calls };
    }
    if (!res || !res.ok) {
      warn({ event: "fax_staff_sync", warn: `erp_http_${(res && res.status) || "error"}`, erp_calls: calls });
      await backoff();
      return { ok: true, skipped: `http_${(res && res.status) || "error"}`, updated: 0, erp_calls: calls };
    }
    const body = res.body || {};
    const items = Array.isArray(body.items) ? body.items.slice(0, STAFF_RESULT_LIMIT) : [];
    for (const item of items) {
      if (!item || !item.mps_doc_id) continue;
      seen.set(String(item.mps_doc_id), item);
    }
    const next = nextCheckpoint(body, cursor);
    const nextMs = Date.parse(next);
    if (items.length < STAFF_RESULT_LIMIT) {
      complete = true;
      break;
    }
    if (!Number.isFinite(nextMs) || nextMs <= Date.parse(cursor)) {
      // 더 나아가지 못하면 여기서 멈춘다. 못 본 대상은 조회한 것으로 치지 않는다.
      break;
    }
    cursor = next;
    nextCursor = next;
    // 이번 확인 대상이 모두 결과에 나왔으면 더 부르지 않는다.
    let pending = false;
    for (const id of focusIds) if (!seen.has(id)) pending = true;
    if (!pending) {
      complete = true;
      break;
    }
  }

  // 쪽이 꽉 차서 멈췄으면 다음 실행이 이어서 보도록 위치를 남긴다. 끝까지 봤으면 지운다.
  if (deps.saveScan) {
    const scan = complete || !nextCursor
      ? { scan_cursor: null, scan_mode: null }
      : { scan_cursor: nextCursor, scan_mode: mode };
    const r = await deps.saveScan(scan);
    if (failed(r)) warn({ event: "fax_staff_sync", warn: "scan_save_failed" });
  }
  const partial = !complete;

  // 결과에 나온 팩스를 한 번에 읽는다(건별 조회 없음).
  const ids = [...seen.keys()];
  const faxById = new Map();
  if (ids.length && deps.getFaxes) {
    const got = await deps.getFaxes(ids);
    if (failed(got)) {
      warn({ event: "fax_staff_sync", warn: "fax_read_failed", erp_calls: calls });
      return { ok: true, skipped: "fax_read_failed", updated: 0, erp_calls: calls };
    }
    for (const fax of got.rows || []) faxById.set(String(fax.id), fax);
    for (const id of ids) if (!faxById.has(id)) missing.add(id);
  }

  let patterns = [];
  if (deps.loadPatterns) {
    const loaded = await deps.loadPatterns();
    patterns = Array.isArray(loaded) ? loaded : (loaded && loaded.rows) || [];
  }

  // 표기 학습: cutoff 이후, 휴지통이 아닌, 직원이 적은 문서명만.
  let learned = 0;
  if (deps.savePattern) {
    for (const [id, item] of seen) {
      const fax = faxById.get(id);
      if (!fax || isTrash(fax)) continue;
      if (!faxIsNewEnough(fax, cutoff)) continue;
      if (fax.title_auto || fax.title_learned) continue;
      if (item.match !== "matched") continue;
      const title = String(fax.title || "").trim();
      const kind = String(item.doc_kind || "").trim();
      if (!title || !kind || isOwnerTitleKind(kind)) continue;
      const suffix = titleSuffix(title, item.victim_name);
      if (!suffix) continue;
      const savedPattern = await deps.savePattern(kind, suffix);
      if (failed(savedPattern)) {
        warn({ event: "fax_staff_sync", warn: "pattern_save_failed" });
        continue;
      }
      const found = patterns.find((p) => p.doc_kind === kind && p.suffix === suffix);
      if (found) found.count = (found.count || 0) + 1;
      else patterns.push({ doc_kind: kind, suffix, count: 1 });
      if (deps.markLearned) {
        const marked = await deps.markLearned(fax.id);
        if (failed(marked)) warn({ event: "fax_staff_sync", warn: "mark_learned_failed" });
      }
      learned += 1;
    }
  }

  // 빈 칸 채우기. 대상 팩스만, 오래된 것부터.
  let updated = 0;
  let saveErrors = 0;
  const checkedNow = [];
  for (const fax of candidates) {
    const id = String(fax.id);
    const item = seen.get(id);
    const receivedMs = Date.parse(fax.received_at);
    if (!item) {
      // 결과가 아직 없다.
      // 끝까지 봤으면 이번 확인 대상은 확인한 것으로 남긴다(마지막 확인 시각 갱신).
      // 이어서 보는 중이면, 이번 쪽이 지나간 구간(scan_cursor 앞)의 대상만 확인한 것으로 본다.
      if (receivedMs < floorMs || !focusIds.has(id)) continue;
      // 쪽이 남아 멈춘 실행에서는 결과에 없던 대상을 확인한 것으로 치지 않는다(ERP 결과는 갱신 시각 순).
      if (complete) checkedNow.push(id);
      continue;
    }
    if (missing.has(id)) continue; // 완전 삭제 등. 건너뛴다.
    const current = faxById.get(id) || fax;
    if (isTrash(current)) continue;
    if (!faxIsNewEnough(current, cutoff)) continue;

    let wrote = false;
    let error = false;
    const keyPatch = shouldApplyStaff(item) ? keywordPatch(current, item.staff_name) : null;
    if (keyPatch && deps.saveKeyword) {
      const r = await deps.saveKeyword(id, { keyword: keyPatch.keyword });
      if (failed(r)) error = true;
      else wrote = true;
    }
    if (!error && deps.saveTitle && item.match === "matched") {
      const branch = deps.getBranchName && current.client_id ? await deps.getBranchName(current.client_id) : "";
      const title = buildFaxTitle(item, branch, patterns);
      const tPatch = titlePatch(current, title);
      if (tPatch) {
        const r = await deps.saveTitle(id, { title: tPatch.title, title_auto: true });
        if (failed(r)) error = true;
        else wrote = true;
      }
    }
    if (error) {
      saveErrors += 1;
      warn({ event: "fax_staff_sync", warn: "save_failed", fax_id: id });
      continue;
    }
    if (wrote) updated += 1;
    const stillKeywordEmpty = isBlank(current.keyword) && !(keyPatch && wrote);
    const stillTitleEmpty = isBlank(current.title);
    // 결과에 나왔지만 아직 빈 칸이 남은 팩스(담당자 없음 등)도 확인한 것으로 남긴다.
    if ((stillKeywordEmpty || stillTitleEmpty) && receivedMs >= floorMs) checkedNow.push(id);
  }

  if (checkedNow.length && deps.markChecked) {
    const r = await deps.markChecked(checkedNow, iso(nowMs));
    if (failed(r)) warn({ event: "fax_staff_sync", warn: "mark_checked_failed" });
  }

  // 체크포인트(since)는 기록용이다. 저장이 실패하면 옮기지 않는다.
  if (!saveErrors && complete) {
    const saved = await deps.saveCheckpoint({ since: iso(nowMs), cutoff });
    if (failed(saved)) warn({ event: "fax_staff_sync", warn: "checkpoint_save_failed" });
  }

  const summary = {
    event: "fax_staff_sync",
    candidates: candidates.length,
    expired,
    beyond_lookback: beyond,
    missing: missing.size,
    due: focus.length,
    mode,
    erp_calls: calls,
    updated,
    learned,
    save_errors: saveErrors,
    complete,
    partial,
  };
  log(summary);
  const { event, ...rest } = summary;
  return { ok: true, skipped: "", ...rest };
}
