/** ERP 매칭 결과로 새 팩스의 검색어에 담당자 이름을 넣는다. 예전 팩스는 건드리지 않는다. */

import { signRawBody } from "./erp-forward.js";

/** 한 번에 받는 ERP 결과 수. ERP 는 결과마다 글 분석과 재해자 조회를 하므로 50보다 작게 둔다. */
export const STAFF_RESULT_LIMIT = 15;
/** 직전 ERP 호출이 타임아웃·오류로 끝났으면 다음 호출은 더 적게 받는다. */
export const STAFF_RESULT_LIMIT_AFTER_ERROR = 8;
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
export const ERP_BACKOFF_MS = 9 * 60 * 1000;
/** 결과가 없는 팩스를 처음 조회한 뒤 이 시간이 지나면 대상에서 뺀다. */
export const GIVE_UP_AFTER_MS = 24 * 60 * 60 * 1000;
/** 잠금이 이보다 오래되면 죽은 실행으로 보고 새로 잡는다. */
export const LOCK_STALE_MS = 2 * 60 * 1000;
export const TRASH_FOLDER = "trash";

/** ERP 미연결 답을 받은 뒤 이 시간이 지나도록 그대로면 반복 확인에서 뺀다. */
export const NO_VICTIM_GRACE_MS = 2 * 60 * 60 * 1000;
/** 뒤로 돌아가 보는 재확인은 이 간격보다 자주 하지 않는다. */
export const RECHECK_LOOKBACK_EVERY_MS = 60 * 60 * 1000;
/** 재확인 시작점을 수신 시각보다 조금 앞에 둔다(ERP 는 updated_at > since 만 준다). */
export const RECHECK_START_MARGIN_MS = 10 * 60 * 1000;
/**
 * 재확인은 지금부터 이 시간보다 앞으로 거슬러 올라가지 않는다.
 * 오늘(12/31) 받은 빈 팩스 가운데 가장 오래된 것이 09:45 이고, 근무일 오후에 배포해도
 * 그날 아침 팩스까지 덮도록 6시간으로 둔다. 12/30 오후 건(15:22)은 다음 날 아침에도 이 범위 밖이다.
 */
export const RECHECK_MAX_LOOKBACK_MS = 6 * 60 * 60 * 1000;
/** 직전 ERP 호출이 실패했다는 표시. 기존 scan_mode 칸에 적어 새 칼럼 없이 다음 호출 limit 을 줄인다. */
export const SCAN_MODE_ERP_ERROR = "erp_error";

const NOTICE_RE = /(fax|팩스|펙스)\s*수신\s*알림|안내문/i;

/** MPS 제목이나 ERP 문서 종류가 FAX수신알림·안내문이면 재해자가 없는 문서로 본다. */
export function isNoticeDoc(fax) {
  return NOTICE_RE.test(String(fax?.title || "")) || NOTICE_RE.test(String(fax?.erp_doc_kind || ""));
}

/** ERP 가 미연결(unclassified/info)이거나 담당자 없이 답했는지. 답을 저장한 적이 없으면 false. */
export function erpAnsweredNoVictim(fax) {
  const match = String(fax?.erp_match || "").trim();
  if (!match) return false;
  if (match === "unclassified" || match === "info") return true;
  return fax?.erp_staff_empty === true;
}

/** 반복 확인 대상에서 뺄 팩스. 휴지통, FAX수신알림·안내문, 미연결 답 뒤 2시간이 지난 건. */
export function isRepeatExcluded(fax, nowMs) {
  if (isTrash(fax)) return true;
  if (isNoticeDoc(fax)) return true;
  if (!erpAnsweredNoVictim(fax)) return false;
  const first = fax?.first_checked_at ? Date.parse(fax.first_checked_at) : NaN;
  const answered = fax?.erp_answered_at ? Date.parse(fax.erp_answered_at) : NaN;
  const base = Number.isFinite(first) ? first : answered;
  if (!Number.isFinite(base)) return false;
  return nowMs - base >= NO_VICTIM_GRACE_MS;
}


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

export const BUCHEON_CLIENT_NAME = "공정노무법인 부천지사";

export function isBucheonFax(fax, bucheonId) {
  return Boolean(bucheonId) && String(fax?.client_id || "") === String(bucheonId);
}

const BUCHEON_KEYWORD_BRANCHES = new Set([
  "금정", "금천", "남구로", "노원", "부천", "부평", "성남", "수원", "시흥", "안산", "안양", "하남",
]);

/** 부천 검색어에는 재해자 이름. 다른 지사 재해자면 '김관재(금천)'처럼 '지사'를 뺀 지사명을 붙인다. */
export function victimKeywordPatch(fax, item, faxBranch) {
  if (fax?.keyword_manual === true) return null;
  const current = String(fax?.keyword || "").trim();
  if (current) return null;
  const original = String(item?.victim_name || "").trim();
  if (!original) return null;
  const short = (v) => {
    let s = String(v || "").trim();
    const wrapped = s.match(/^[(（]\s*(.*?)\s*[)）]$/);
    if (wrapped) s = wrapped[1].trim();
    return shortBranch(s).replace(/\s*지사$/, "").trim();
  };
  const victim = short(item?.victim_branch);
  const receiving = short(faxBranch);
  // 이름에 이미 지사 표시가 붙어 있으면 다시 붙이지 않고 표시만 맞춘다.
  const attached = original.match(/^(.+?)\s*[(（]\s*([^()（）]+?)\s*[)）]$/);
  if (attached) {
    const suffix = short(attached[2]);
    const raw = attached[2].trim();
    if (suffix && (suffix === victim || (!victim && (suffix === receiving || /지사$/.test(raw) || BUCHEON_KEYWORD_BRANCHES.has(suffix))))) {
      if (victim) return { keyword: receiving && victim === receiving ? attached[1].trim() : attached[1].trim() + "(" + victim + ")" };
      return { keyword: attached[1].trim() + "(" + suffix + ")" };
    }
  }
  if (victim && receiving && victim !== receiving) return { keyword: original + "(" + victim + ")" };
  return { keyword: original };
}

/** 부천 담당자 칸. 비어 있고 직원이 손대지 않았을 때만. */
export function staffNamePatch(fax, staffName) {
  if (fax?.staff_name_manual === true) return null;
  const staff = String(staffName || "").trim();
  const current = String(fax?.staff_name || "").trim();
  if (!staff || current) return null;
  return { staff_name: staff };
}

export function faxNeedsFill(fax, bucheonId) {
  if (isBlank(fax?.keyword) || isBlank(fax?.title)) return true;
  if (!isBucheonFax(fax, bucheonId)) return false;
  if (fax?.staff_name_manual === true) return false;
  return isBlank(fax?.staff_name);
}

/**
 * 부천지사 문서명 규칙(대표 확정, 12/31).
 * ERP 결과 item 의 항목만으로 만든다. ERP title_suggestion 은 쓰지 않는다
 * (이름이 빠지거나, 지사명이 '금천지사'로 붙거나, 병원 전화번호가 붙는 문제가 있다).
 * 확실하게 만들 수 없으면 빈 문자열을 돌려주고, 그때는 아무것도 쓰지 않는다.
 */

/** 부천 문서명에 쓰는 재해자 이름. 다른 지사 재해자면 '김관재(금천)'처럼 짧은 지사명을 붙인다. */
export function bucheonDisplayName(item, faxBranch) {
  const name = String(item?.victim_name || "").trim();
  if (!name) return "";
  const short = (v) => shortBranch(v).replace(/\s*지사$/, "").trim();
  const victim = short(item?.victim_branch);
  const doc = short(item?.doc_branch) || short(faxBranch);
  if (victim && doc && victim !== doc) return name + "(" + victim + ")";
  return name;
}

/** 병원명에서 전화번호, 근로복지공단, 지사명 같은 군더더기를 뺀다. */
export function cleanHospitalName(value) {
  let s = String(value || "");
  s = s.replace(/[\(（\[][^\)）\]]*(?:\d{2,4}\s*[-–)]\s*\d{3,4}\s*[-–]\s*\d{4}|전화|TEL)[^\)）\]]*[\)）\]]/gi, " ");
  s = s.replace(/\(?\d{2,4}\s*[-–]\s*\d{3,4}\s*[-–]\s*\d{4}\)?/g, " ");
  s = s.replace(/근로복지공단/g, " ");
  s = s.replace(/[\(（]\s*\S*지사\s*[\)）]/g, " ");
  return s.replace(/\s+/g, "").trim();
}

function insuranceWord(value) {
  const s = String(value || "").replace(/\s+/g, "");
  if (s === "고용" || s === "고용보험") return "고용보험";
  if (s === "산재" || s === "산재보험") return "산재보험";
  return "";
}

/** ERP #339 가 더하는 fax/results 칸. 값 형식이 다르면 모르는 값으로 본다. */
function erpText(item, key) {
  const v = item?.[key];
  if (v === undefined || v === null || typeof v !== "string") return "";
  return v.replace(/\s+/g, "").trim();
}
function hasNewDecisionFormat(item) {
  return ["benefit", "result", "supplement_topic", "additional_injury"].some((k) => Object.prototype.hasOwnProperty.call(item, k));
}

const DECISION_SUBJECTS = [
  "본인부담치료비", "본인부담의료비", "휴업급여", "장해급여", "장해일시금", "장해보상일시금",
  "장해보상연금", "장해연금", "장해일시보상금", "요양급여", "장의비", "간병급여", "상병보상연금",
  "유족급여", "유족보상연금", "유족보상일시금", "유족연금", "직업재활급여", "재활급여",
  "최초요양", "재요양", "추가상병", "요양", "치료종결",
];
const DECISION_OUTCOMES = {
  "지급": "positive", "승인": "positive", "인정": "positive",
  "부지급": "negative", "불승인": "negative", "불인정": "negative", "각하": "negative", "반려": "negative",
  "일부승인": "partial", "일부지급": "partial", "지급제한": "negative",
};
const sortedByLength = (xs) => [...xs].sort((a, b) => b.length - a.length);

/** 결정 항목을 대상(휴업급여 등)과 결과(지급·부지급 등)로 나눈다. 알아볼 수 없으면 null. */
function parseDecisionValue(value) {
  if (Object.prototype.hasOwnProperty.call(DECISION_OUTCOMES, value)) return { subject: "", outcome: value };
  for (const subject of sortedByLength(DECISION_SUBJECTS)) {
    if (value === subject) return { subject, outcome: "" };
    if (value.startsWith(subject)) {
      const rest = value.slice(subject.length).replace(/^[·\-:/()（）]+|[·\-:/()（）]+$/g, "").replace(/결정$/, "");
      if (Object.prototype.hasOwnProperty.call(DECISION_OUTCOMES, rest)) return { subject, outcome: rest };
    }
  }
  return null;
}

/** ERP #339 의 decision, benefit, result 에서 결정 대상 하나를 고른다. 불분명하면 "". */
function decisionSubject(item) {
  let subject = "";
  let polarity = "";
  for (const key of ["decision", "benefit", "result"]) {
    const raw = item[key];
    if (raw === undefined || raw === null) continue;
    if (typeof raw !== "string") return "";
    const value = erpText(item, key);
    if (!value) continue;
    const parsed = parseDecisionValue(value);
    if (!parsed) return "";
    if (key === "benefit" && (!parsed.subject || parsed.outcome)) return "";
    if (parsed.subject) {
      if (subject && subject !== parsed.subject) return "";
      subject = parsed.subject;
    }
    if (parsed.outcome) {
      const p = DECISION_OUTCOMES[parsed.outcome];
      if (polarity && polarity !== p) return "";
      polarity = p;
    }
  }
  return subject;
}

// ERP #339 가 정해 둔 주제(소음성난청, 난청, COPD, 근골격계)와 대표가 정한 보완 주제.
const SUPPLEMENT_TOPICS = new Set([
  "소음성난청", "난청", "COPD", "진폐", "근골격계",
  "뇌심혈관", "정신질환", "직업성암", "추가상병", "재요양",
]);
function isSupplementTitleKind(kind, sub) {
  return /보완\s*요청/.test(kind) || /보완\s*요청/.test(sub);
}

const GENERIC_DOC_KINDS = new Set(["", "기타", "기타 안내문", "안내문", "미분류", "알 수 없음"]);

/**
 * 부천 문서명. 만들 수 없으면 "".
 * item: match, victim_name, victim_branch, doc_branch, doc_kind, doc_sub, insurance,
 *       exam_type, disease, exam_hospital, decision, benefit, result, supplement_topic,
 *       additional_injury(ERP #339), doc_detail(선택)
 */
export function buildBucheonFaxTitle(item, faxBranch) {
  if (!item || item.match !== "matched") return "";
  const who = bucheonDisplayName(item, faxBranch);
  if (!who) return "";
  const kind = String(item.doc_kind || "").trim();
  const sub = String(item.doc_sub || "").trim();
  const examType = String(item.exam_type || "").trim();
  const join = (...bits) => bits.map((b) => String(b || "").trim()).filter(Boolean).join(" ");

  // 보완요청으로 분류됐지만 특진·진찰요구 정보가 있으면 서로 맞지 않으므로 쓰지 않는다.
  if (isSupplementTitleKind(kind, sub)) {
    const present = (v) => v !== undefined && v !== null && !(typeof v === "string" && !v.trim());
    if (present(item.exam_type) || present(item.exam_hospital)) return "";
  }

  // 특진·진찰요구서
  if (examType) {
    const hospital = cleanHospitalName(item.exam_hospital);
    if (!hospital) return "";
    if (examType === "난청특진") return join(who, "난청특진", hospital);
    if (/^COPD\s*특진$/.test(examType)) return join(who, "COPD 특진", hospital);
    const disease = String(item.disease || "").trim();
    if (!disease) return "";
    return join(who, disease, examType, hospital);
  }
  if (/진찰\s*요구서|특진/.test(kind)) return ""; // 특진인데 종류를 모르면 쓰지 않는다.

  // 자격이력내역서: 보험 구분이 있을 때만. 없으면 ERP 처럼 고용으로 보지 않는다.
  if (sub === "자격이력" || /자격\s*이력/.test(kind)) {
    const ins = insuranceWord(item.insurance);
    if (!ins) return "";
    return join(who, ins);
  }

  // 일용근로·노무제공내역서
  if (sub === "일용근로" || /일용\s*근로|노무\s*제공\s*내역/.test(kind)) {
    return join(who, "일용근로노무제공내역");
  }

  // 소견서: ERP #339 additional_injury(true/false). 없으면 기존 방식.
  if (/소견서/.test(kind)) {
    const add = item.additional_injury;
    const hint = kind + " " + sub + " " + String(item.doc_detail || "");
    if (add === true) return join(who, "추가상병소견서");
    if (add === false) {
      // 문서 종류 자체가 추가상병소견서인데 false 이면 서로 맞지 않으므로 쓰지 않는다.
      if (/추가\s*상병/.test(kind)) return "";
      return join(who, "소견서");
    }
    if (add !== undefined && add !== null && !(typeof add === "string" && !add.trim())) return "";
    if (/추가\s*상병/.test(hint)) return join(who, "추가상병소견서");
    if (/요양\s*급여\s*신청\s*소견서/.test(hint) || sub === "일반") return join(who, "소견서");
    return "";
  }

  // 결정통지서: 결정내용이 있을 때만. 처리결과알림이면 그 이름으로.
  if (/결정\s*통지서|처리\s*결과\s*알림/.test(kind)) {
    const isResultNotice = /처리\s*결과\s*알림/.test(kind);
    const anyDecision = ["decision", "benefit", "result"].some((k) => {
      const v = item[k];
      return v !== undefined && v !== null && !(typeof v === "string" && !v.trim());
    });
    if (hasNewDecisionFormat(item) && anyDecision) {
      const subject = decisionSubject(item);
      if (subject) return join(who, subject, isResultNotice ? "처리결과알림" : "결정통지서");
      return "";
    }
    const decision = String(item.decision || "").replace(/\s+/g, "").trim();
    if (isResultNotice) {
      const what = String(item.doc_detail || decision || "").trim();
      return what ? join(who, what, "처리결과알림") : "";
    }
    if (!decision) return "";
    return join(who, decision, "결정통지서");
  }

  // 보완요청: 정해진 주제만 쓴다. ERP supplement_topic, 없으면 기존 doc_detail.
  if (isSupplementTitleKind(kind, sub)) {
    const rawTopic = item.supplement_topic;
    let topic = "";
    if (rawTopic !== undefined && rawTopic !== null && !(typeof rawTopic === "string" && !rawTopic.trim())) {
      if (typeof rawTopic !== "string") return "";
      topic = erpText(item, "supplement_topic").replace(/보완요청$/, "");
    } else {
      topic = String(item.doc_detail || "").replace(/\s+/g, "").trim();
    }
    if (/^copd$/i.test(topic)) topic = "COPD";
    if (!SUPPLEMENT_TOPICS.has(topic)) return "";
    return join(who, topic, "보완요청");
  }

  // 그 밖의 문서: '{이름} {문서 종류}'
  if (GENERIC_DOC_KINDS.has(kind)) return "";
  if (/수신\s*알림/.test(kind)) return "";
  return join(who, kind);
}

/**
 * 아직 이름이 없는 '문서 종류만' 문서명인지.
 * 부천에 실제로 자동으로 붙던 문서 종류 이름만 인정한다. 목록에 없으면 직원이 쓴 것일 수 있어 바꾸지 않는다.
 */
const KIND_ONLY_TITLES = new Set([
  "자격이력내역서",
  "자격이력",
  "노무제공내역서",
  "일용근로노무제공내역서",
  "일용근로·노무제공내역서",
  "진찰요구서",
  "특별진찰요구서",
  "소견서",
  "자료보완요청",
  "보완요청",
  "결정통지서",
  "휴업통지서",
  "처리결과알림",
  "본인부담치료비통지서",
  "보험급여결정통지서",
]);

export function isKindOnlyTitle(title, victimName) {
  const t = String(title || "").trim();
  if (!t) return false;
  const compact = t.replace(/\s+/g, "");
  const name = String(victimName || "").replace(/\s+/g, "");
  if (name && compact.includes(name)) return false;
  return KIND_ONLY_TITLES.has(compact);
}

/** 여러 문서가 한 팩스에 묶인 문서명인지. 쉼표로 나뉘어 있으면 한 종류로 바꾸지 않는다. */
export function isCombinedTitle(title) {
  return /[,，、]/.test(String(title || ""));
}

/**
 * 부천 문서명을 규칙대로 바꿀 수 있는 팩스인지.
 * - 직원이 고친 문서명(title_manual)은 바꾸지 않는다.
 * - 비어 있으면 채운다.
 * - 비어 있지 않으면 자동으로 붙은 문서명(title_auto)이고, 아직 이름이 없는 '문서 종류만' 형태이며,
 *   여러 문서가 묶이지 않았을 때만 바꾼다.
 * - title_manual 칸이 아직 없으면(마이그레이션 전) 비어 있지 않은 문서명은 바꾸지 않는다.
 */
export function bucheonTitlePatch(fax, item, faxBranch, opts = {}) {
  if (!fax || fax.title_manual === true) return null;
  const current = String(fax.title || "").trim();
  if (current) {
    if (!opts.manualColumn) return null;
    if (fax.title_auto !== true) return null;
    if (isCombinedTitle(current)) return null;
    if (!isKindOnlyTitle(current, item?.victim_name)) return null;
  }
  // 예전에 ERP 가 처리결과알림을 결정통지서로 저장한 경우, MPS 의 기존 자동 문서명으로 종류를 가른다.
  // 위 보호 조건을 모두 통과한 문서명에만 적용한다.
  let titleItem = item;
  const compactCurrent = current.replace(/\s+/g, "");
  const erpKind = String(item?.doc_kind || "").replace(/\s+/g, "");
  const hasDecisionValues = Boolean(item && ["decision", "benefit", "result"].some((k) => erpText(item, k)));
  if (item && current && hasNewDecisionFormat(item) && hasDecisionValues) {
    if (compactCurrent === "처리결과알림" && /결정통지서/.test(erpKind)) {
      titleItem = { ...item, doc_kind: "처리결과알림" };
    } else if (/처리결과알림/.test(erpKind) && ["결정통지서", "보험급여결정통지서", "본인부담치료비통지서"].includes(compactCurrent)) {
      return null;
    }
  }
  const next = buildBucheonFaxTitle(titleItem, faxBranch);
  if (!next || next === current) return null;
  // ERP 가 특진 문서를 보완요청으로 잘못 분류하면 특진 정보도 비워서 보낸다.
  // MPS 의 기존 문서명이 진찰요구서이면 보완요청으로 바꾸지 않는다.
  if (["진찰요구서", "특별진찰요구서"].includes(compactCurrent) && item &&
      isSupplementTitleKind(String(item.doc_kind || "").trim(), String(item.doc_sub || "").trim())) return null;
  if (item && hasNewDecisionFormat(item) && hasDecisionValues && compactCurrent === "본인부담치료비통지서" && !next.endsWith("본인부담치료비 결정통지서")) return null;
  return { title: next, title_auto: true, previous: current };
}

/** 부천 팩스이고 문서명 규칙 대상일 수 있는지(후보 목록과 무관하게 이번 결과에 나온 팩스에서 고를 때). */
export function bucheonTitleMaybeTarget(fax, bucheonId, manualColumn) {
  if (!isBucheonFax(fax, bucheonId)) return false;
  if (fax?.title_manual === true) return false;
  const current = String(fax?.title || "").trim();
  if (!current) return true;
  if (!manualColumn) return false;
  return fax?.title_auto === true;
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
    const result = await runLocked(deps, { log, warn, nowMs });
    // 이름 조회는 이번 실행의 ERP 결과 조회가 오류 없이 끝났을 때만 한다.
    if (deps.lookupVictims && result && result.ok && TITLE_NAME_LOOKUP_AFTER.has(String(result.skipped || ""))) {
      try {
        const extra = await lookupStaffByTitleName(deps, { log, warn });
        return { ...result, ...extra };
      } catch (_) {
        warn({ event: "fax_staff_title_name", warn: "error" });
      }
    }
    return result;
  } finally {
    if (locked && deps.releaseLock) {
      const rel = await deps.releaseLock();
      if (failed(rel)) warn({ event: "fax_staff_sync", warn: "unlock_failed" });
    }
  }
}

async function runLocked(deps, { log, warn, nowMs }) {
  let bucheonId = "";
  if (deps.getBucheonId) {
    try { bucheonId = String(await deps.getBucheonId() || ""); } catch (_) { bucheonId = ""; }
  }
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
  let excluded = 0;
  for (const fax of listed.rows || []) {
    if (!fax || isTrash(fax)) continue;
    if (!faxIsNewEnough(fax, cutoff)) continue;
    if (!faxNeedsFill(fax, bucheonId)) continue;
    const first = fax.first_checked_at ? Date.parse(fax.first_checked_at) : NaN;
    if (Number.isFinite(first) && first < giveUpBefore) {
      expired += 1;
      continue;
    }
    // 재해자가 없는 문서(FAX수신알림·안내문, 미연결로 답한 뒤 2시간이 지난 건)는 반복 확인하지 않는다.
    // 나중에 ERP 에서 연결되면 updated_at 이 바뀌어 아래 증분 조회(since 이후)에 다시 나온다.
    if (isRepeatExcluded(fax, nowMs)) {
      excluded += 1;
      continue;
    }
    candidates.push(fax);
  }

  const lookbackDays = Number(checkpoint.erp_lookback_days) > 0
    ? Number(checkpoint.erp_lookback_days)
    : DEFAULT_ERP_LOOKBACK_DAYS;
  // ERP 가 실제로 돌려주는 가장 오래된 시각. 여유를 둔다.
  const floorMs = nowMs - lookbackDays * 24 * 60 * 60 * 1000 + LOOKBACK_MARGIN_MS;

  // 4. 조회 시작점(since)은 ERP 가 돌려준 next_since 로만 앞으로 간다.
  //    비어 있는 오래된 팩스의 수신 시각에 묶이지 않는다.
  const storedSinceMs = Date.parse(checkpoint.since || "");
  const watermarkMs = Math.max(Number.isFinite(storedSinceMs) ? storedSinceMs : floorMs, floorMs);

  candidates.sort((a, b) => Date.parse(a.received_at) - Date.parse(b.received_at));
  const beyond = candidates.filter((f) => Date.parse(f.received_at) < floorMs).length;

  const lastCheckMs = (f) => {
    const last = f.last_checked_at ? Date.parse(f.last_checked_at) : NaN;
    if (Number.isFinite(last)) return last;
    const first = f.first_checked_at ? Date.parse(f.first_checked_at) : NaN;
    return Number.isFinite(first) ? first : NaN;
  };
  const inLookback = (f) => Date.parse(f.received_at) >= floorMs;

  // 지난 실행이 뒤로 돌아가 보는 재확인을 끝내지 못했으면 이어서 본다.
  // 재확인은 지금부터 RECHECK_MAX_LOOKBACK 보다 앞으로 가지 않는다.
  const recheckFloorMs = Math.max(floorMs, nowMs - RECHECK_MAX_LOOKBACK_MS);
  const savedCursor = checkpoint.scan_cursor ? Date.parse(checkpoint.scan_cursor) : NaN;
  const savedMode = String(checkpoint.scan_mode || "");
  const previousErpError = savedMode === SCAN_MODE_ERP_ERROR;
  // 실패 표시(erp_error)가 있어도, 그 전에 이어보던 재확인 위치가 있으면 그 위치에서 이어 본다.
  const continueRecheck = (savedMode === "recheck" || previousErpError) && Number.isFinite(savedCursor)
    && savedCursor >= recheckFloorMs && savedCursor < watermarkMs;

  // 증분 조회가 놓쳤을 수 있는 후보: 받았지만 since 보다 먼저 ERP 에서 처리된 새 팩스,
  // 또는 결과에는 나왔지만 아직 담당자가 없는(matched, 담당자 있음) 팩스.
  const recheckBefore = nowMs - RECHECK_INTERVAL_MS;
  // 지난 증분 조회가 쪽을 남기고 멈췄으면, 아직 확인하지 않은 새 팩스는 뒤쪽 쪽에 있을 수 있다.
  // 그때는 뒤로 돌아가지 않고 증분을 이어 본다.
  const incrementalPartial = checkpoint.scan_mode === "partial";
  const missedNew = incrementalPartial ? [] : candidates.filter((f) => !Number.isFinite(lastCheckMs(f)) && inLookback(f)
    && Date.parse(f.received_at) < watermarkMs);
  const pendingStaff = candidates.filter((f) => {
    const last = lastCheckMs(f);
    return Number.isFinite(last) && last <= recheckBefore && inLookback(f);
  });
  // 수신이 재확인 범위보다 오래된 빈 건은 시작점을 끌어내리지 않는다.
  // ERP 에서 나중에 다시 바뀌면 updated_at 이 새로워져 증분 조회(since 이후)에 나온다.
  const recheckPool = [...missedNew, ...pendingStaff]
    .filter((f) => Date.parse(f.received_at) >= recheckFloorMs)
    .sort((a, b) => Date.parse(a.received_at) - Date.parse(b.received_at));
  const lastRecheckMs = checkpoint.last_recheck_at ? Date.parse(checkpoint.last_recheck_at) : NaN;
  const recheckGapOk = !Number.isFinite(lastRecheckMs) || lastRecheckMs <= nowMs - RECHECK_LOOKBACK_EVERY_MS;
  const wantRecheck = continueRecheck || (recheckPool.length > 0 && (missedNew.length > 0 || recheckGapOk));

  let mode = wantRecheck ? "recheck" : "incremental";
  let sinceMs;
  if (mode === "recheck") {
    if (continueRecheck) {
      sinceMs = savedCursor;
    } else {
      sinceMs = Math.max(Date.parse(recheckPool[0].received_at) - RECHECK_START_MARGIN_MS, recheckFloorMs);
    }
    if (sinceMs >= watermarkMs) {
      // 되돌아갈 필요가 없다. 증분 조회로 충분하다.
      mode = "incremental";
    }
  }
  if (mode === "incremental") sinceMs = watermarkMs;

  // 채울 후보가 없고 되돌아가 볼 것도 없으면 ERP 를 부르지 않는다.
  // 반복 확인에서 뺀 팩스만 남아 있어도 증분 조회는 한다. 나중에 ERP 에서 연결되면 그때 채운다.
  if (!candidates.length && !excluded && mode !== "recheck") {
    log({ event: "fax_staff_sync", candidates: 0, expired, excluded, erp_calls: 0, updated: 0 });
    return { ok: true, skipped: "no_candidates", updated: 0, candidates: 0, expired, excluded, erp_calls: 0 };
  }

  // 5. 직전 ERP 타임아웃·오류 뒤 쉬는 시간이면 ERP 를 부르지 않는다.
  const backoffMs = checkpoint.backoff_until ? Date.parse(checkpoint.backoff_until) : NaN;
  if (Number.isFinite(backoffMs) && backoffMs > nowMs) {
    log({ event: "fax_staff_sync", candidates: candidates.length, excluded, erp_calls: 0, updated: 0, skipped: "backoff" });
    return { ok: true, skipped: "backoff", updated: 0, candidates: candidates.length, excluded, erp_calls: 0 };
  }

  const backoff = async () => {
    if (!deps.setBackoff) return;
    const r = await deps.setBackoff(iso(nowMs + ERP_BACKOFF_MS));
    if (failed(r)) warn({ event: "fax_staff_sync", warn: "backoff_save_failed" });
  };

  // 타임아웃이면 ERP 가 next_since 를 주지 않는다. 이번 호출의 시작 위치를 남겨
  // 다음 실행이 같은 쪽을 더 작은 limit 으로 다시 보게 한다. 앞으로 건너뛰지는 않는다.
  const rememberErpError = async () => {
    if (!deps.saveScan) return;
    const scan = {
      scan_cursor: mode === "recheck" ? cursor : null,
      scan_mode: SCAN_MODE_ERP_ERROR,
    };
    const r = await deps.saveScan(scan);
    if (failed(r)) warn({ event: "fax_staff_sync", warn: "scan_save_failed" });
  };

  // 한 번도 조회하지 않은 후보가 50건을 넘는 백로그일 때만 최대 3회.
  const neverChecked = candidates.filter((f) => !Number.isFinite(lastCheckMs(f)) && inLookback(f));
  const maxCalls = neverChecked.length > BACKLOG_THRESHOLD ? BACKLOG_MAX_ERP_CALLS : MAX_ERP_CALLS_PER_RUN;
  // 직전 호출이 실패했으면 한 번에 받는 수를 줄인다. 성공하면 아래 saveScan 이 표시를 지운다.
  const resultLimit = previousErpError ? STAFF_RESULT_LIMIT_AFTER_ERROR : STAFF_RESULT_LIMIT;

  const candidateIds = new Set(candidates.map((f) => String(f.id)));
  const seen = new Map(); // id -> ERP item
  const missing = new Set();
  let calls = 0;
  let complete = false; // 조회 구간을 끝까지 봤는지
  let cursor = iso(sinceMs);
  let nextCursor = "";
  let reachedMs = sinceMs; // 이번 실행이 읽은 마지막 위치(next_since)

  while (calls < maxCalls) {
    const ts = Math.floor(deps.nowMs() / 1000);
    const signed = await signResultsQuery(deps.secret, ts, cursor, resultLimit);
    let res;
    calls += 1;
    try {
      res = await deps.getResults(resultsUrl(deps.intakeUrl, cursor, resultLimit), signed.signature);
    } catch (err) {
      const timeout = err && (err.name === "TimeoutError" || err.name === "AbortError");
      warn({ event: "fax_staff_sync", warn: timeout ? "erp_timeout" : "erp_network", erp_calls: calls, since: cursor, limit: resultLimit, mode });
      await backoff();
      await rememberErpError();
      return { ok: true, skipped: timeout ? "erp_timeout" : "network", updated: 0, erp_calls: calls };
    }
    if (!res || !res.ok) {
      warn({ event: "fax_staff_sync", warn: `erp_http_${(res && res.status) || "error"}`, erp_calls: calls, since: cursor, limit: resultLimit, mode });
      await backoff();
      await rememberErpError();
      return { ok: true, skipped: `http_${(res && res.status) || "error"}`, updated: 0, erp_calls: calls };
    }
    const body = res.body || {};
    const items = Array.isArray(body.items) ? body.items.slice(0, resultLimit) : [];
    for (const item of items) {
      if (!item || !item.mps_doc_id) continue;
      seen.set(String(item.mps_doc_id), item);
    }
    // next_since 가 없으면 이번 쪽 마지막 결과의 updated_at 을 쓴다. 그것도 없으면 옮기지 않는다.
    let next = nextCheckpoint(body, "");
    if (!next) {
      for (const item of items) {
        const t = item && item.updated_at ? Date.parse(item.updated_at) : NaN;
        if (Number.isFinite(t) && (!next || t > Date.parse(next))) next = iso(t);
      }
    }
    if (!next) next = cursor;
    const nextMs = Date.parse(next);
    if (Number.isFinite(nextMs) && nextMs > reachedMs) reachedMs = nextMs;
    if (items.length < resultLimit) {
      complete = true;
      break;
    }
    if (!Number.isFinite(nextMs) || nextMs <= Date.parse(cursor)) {
      // 더 나아가지 못하면 여기서 멈춘다. 못 본 대상은 조회한 것으로 치지 않는다.
      break;
    }
    cursor = next;
    nextCursor = next;
    if (mode === "recheck" && nextMs >= watermarkMs) {
      // 재확인이 증분 위치까지 따라잡았다. 나머지는 다음 증분 조회가 본다.
      complete = true;
      break;
    }
  }

  // 재확인이 쪽을 남기고 멈췄으면 다음 실행이 이어서 본다. 그 밖에는 이어볼 위치를 지운다.
  if (deps.saveScan) {
    let scan = { scan_cursor: null, scan_mode: null };
    if (mode === "recheck" && !complete && nextCursor && Date.parse(nextCursor) < watermarkMs) {
      scan = { scan_cursor: nextCursor, scan_mode: "recheck" };
    } else if (mode === "incremental" && !complete) {
      scan = { scan_cursor: null, scan_mode: "partial" };
    }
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

  // 빈 칸 채우기. 이번 결과에 나온 팩스 가운데 cutoff 이후, 휴지통이 아닌 것만. 오래된 것부터.
  // 후보 목록에 없던 팩스(반복 확인에서 뺀 팩스 등)도 결과가 새로 나오면 빈 칸만 채운다.
  // faxes.title_manual 칸이 있을 때만 비어 있지 않은 부천 자동 문서명을 바꾼다.
  // getFaxes 가 그 칸을 읽은 뒤에 정해지므로 여기서 본다.
  const titleManualReady = deps.titleManualReady === true;
  const targets = new Map();
  for (const fax of candidates) targets.set(String(fax.id), fax);
  for (const [id, fax] of faxById) {
    if (targets.has(id) || !fax || isTrash(fax)) continue;
    if (!faxIsNewEnough(fax, cutoff)) continue;
    if (!faxNeedsFill(fax, bucheonId)) {
      // 부천은 문서 종류만 있는 자동 문서명도 규칙 대상이다. 이번 결과에 나온 팩스만 보고,
      // 후보 목록이나 재확인 범위는 넓히지 않는다.
      if (!bucheonTitleMaybeTarget(fax, bucheonId, titleManualReady)) continue;
    }
    targets.set(id, fax);
  }
  const ordered = [...targets.values()].sort((a, b) => Date.parse(a.received_at) - Date.parse(b.received_at));

  let updated = 0;
  let saveErrors = 0;
  const checkedNow = [];
  const answers = [];
  const queryStartMs = sinceMs;
  for (const fax of ordered) {
    const id = String(fax.id);
    const item = seen.get(id);
    const receivedMs = Date.parse(fax.received_at);
    if (!item) {
      // 결과가 이번 조회 구간에 없다.
      // 조회 시작이 수신 시각보다 앞이고 끝까지 봤을 때만 확인한 것으로 남긴다.
      if (!candidateIds.has(id)) continue;
      if (receivedMs < floorMs || receivedMs < queryStartMs) continue;
      if (complete) checkedNow.push(id);
      continue;
    }
    if (missing.has(id)) continue; // 완전 삭제 등. 건너뛴다.
    const current = faxById.get(id) || fax;
    if (isTrash(current)) continue;
    if (!faxIsNewEnough(current, cutoff)) continue;

    let wrote = false;
    let error = false;
    const bucheon = isBucheonFax(current, bucheonId);
    let keyPatch = null;
    let staffPatch = null;
    let staffWrote = false;
    if (bucheon) {
      const branch = deps.getBranchName && current.client_id ? await deps.getBranchName(current.client_id) : "";
      if (item.match === "matched") keyPatch = victimKeywordPatch(current, item, branch);
      if (shouldApplyStaff(item)) staffPatch = staffNamePatch(current, item.staff_name);
    } else {
      keyPatch = shouldApplyStaff(item) ? keywordPatch(current, item.staff_name) : null;
    }
    if (keyPatch && deps.saveKeyword) {
      const r = await deps.saveKeyword(id, { keyword: keyPatch.keyword }, bucheon ? { bucheon: true } : undefined);
      if (failed(r)) error = true;
      else wrote = true;
    }
    if (!error && staffPatch && deps.saveStaffName) {
      const r = await deps.saveStaffName(id, { staff_name: staffPatch.staff_name });
      if (failed(r)) error = true;
      else { wrote = true; staffWrote = true; }
    }
    let titleWrote = false;
    if (!error && bucheon) {
      // 부천: ERP 항목으로 대표 규칙을 직접 만든다. 빈 문서명, 또는 이름이 없는 자동 '문서 종류만' 문서명만 바꾼다.
      const branch = deps.getBranchName && current.client_id ? await deps.getBranchName(current.client_id) : "";
      const bPatch = bucheonTitlePatch(current, item, branch, { manualColumn: titleManualReady });
      if (bPatch) {
        let r = null;
        if (deps.saveBucheonTitle) {
          r = await deps.saveBucheonTitle(id, { title: bPatch.title, title_auto: true }, bPatch.previous, { manualColumn: titleManualReady });
        } else if (!bPatch.previous && deps.saveTitle) {
          r = await deps.saveTitle(id, { title: bPatch.title, title_auto: true });
        }
        if (r) {
          if (failed(r)) error = true;
          else { wrote = true; titleWrote = true; }
        }
      }
    } else if (!error && deps.saveTitle && item.match === "matched") {
      const branch = deps.getBranchName && current.client_id ? await deps.getBranchName(current.client_id) : "";
      const title = buildFaxTitle(item, branch, patterns);
      const tPatch = titlePatch(current, title);
      if (tPatch) {
        const r = await deps.saveTitle(id, { title: tPatch.title, title_auto: true });
        if (failed(r)) error = true;
        else { wrote = true; titleWrote = true; }
      }
    }
    if (error) {
      saveErrors += 1;
      warn({ event: "fax_staff_sync", warn: "save_failed", fax_id: id });
      continue;
    }
    if (wrote) updated += 1;
    const stillKeywordEmpty = isBlank(current.keyword) && !(keyPatch && wrote);
    const stillTitleEmpty = isBlank(current.title) && !titleWrote;
    const stillStaffEmpty = bucheon && current.staff_name_manual !== true && isBlank(current.staff_name) && !staffWrote;
    // 결과에 나왔지만 아직 빈 칸이 남은 팩스(담당자 없음 등)도 확인한 것으로 남기고, ERP 답을 적어 둔다.
    if ((stillKeywordEmpty || stillTitleEmpty || stillStaffEmpty) && receivedMs >= floorMs) {
      checkedNow.push(id);
      answers.push({
        fax_id: id,
        erp_match: String(item.match || "").slice(0, 20),
        erp_doc_kind: String(item.doc_kind || "").slice(0, 80),
        erp_staff_empty: !String(item.staff_name || "").trim(),
      });
    }
  }

  if (checkedNow.length && deps.markChecked) {
    const r = await deps.markChecked(checkedNow, iso(nowMs));
    if (failed(r)) warn({ event: "fax_staff_sync", warn: "mark_checked_failed" });
  }
  if (answers.length && deps.saveErpAnswers) {
    const r = await deps.saveErpAnswers(answers);
    if (failed(r)) warn({ event: "fax_staff_sync", warn: "erp_answer_save_failed" });
  }

  // 조회 시작점(since)은 ERP next_since 로만 앞으로 간다. 저장이 실패하면 옮기지 않는다.
  // 재확인이 도중에 멈췄으면 아직 since 앞을 보는 중이라 since 는 그대로 둔다.
  let newSince = "";
  if (!saveErrors) {
    if (mode === "incremental" && reachedMs > watermarkMs) newSince = iso(reachedMs);
    if (mode === "recheck" && complete && reachedMs > watermarkMs) newSince = iso(reachedMs);
  }
  if (newSince) {
    const saved = await deps.saveCheckpoint({ since: newSince, cutoff });
    if (failed(saved)) warn({ event: "fax_staff_sync", warn: "checkpoint_save_failed" });
  }
  if (mode === "recheck" && deps.saveRecheckAt && !continueRecheck) {
    const r = await deps.saveRecheckAt(iso(nowMs));
    if (failed(r)) warn({ event: "fax_staff_sync", warn: "recheck_save_failed" });
  }

  const summary = {
    event: "fax_staff_sync",
    candidates: candidates.length,
    expired,
    excluded,
    beyond_lookback: beyond,
    missing: missing.size,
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

// ---------------------------------------------------------------------------
// 문서명 이름으로 담당자 찾기 (대표 승인 12/31).
// ERP 가 재해자를 잇지 못한 팩스에서, 직원이 쓴 문서명 앞의 이름과 지사(지사 그룹)로
// ERP 의 가벼운 읽기 창구를 불러 재해자가 정확히 한 명이면 빈 칸에만 담당자를 넣는다.
// ---------------------------------------------------------------------------

/** 한 실행에서 이름 조회 창구를 부르는 최대 횟수. */
export const TITLE_NAME_LOOKUPS_PER_RUN = 5;
/** 이름 조회를 한 팩스는 이 시간 동안 다시 조회하지 않는다(다시는 조회하지 않음). */
export const TITLE_NAME_LOOKUP_TTL_MS = 365 * 24 * 60 * 60 * 1000;
export const VICTIM_LOOKUP_PATH = "/api/intake/v1/fax/victim-lookup";
/** 이름 조회 창구가 아직 없을 때(404) 다시 확인하기까지 쉬는 시간. */
export const VICTIM_LOOKUP_MISSING_TTL_MS = 6 * 60 * 60 * 1000;

/** MPS clients.group_id 로 묶인 지사 그룹. 그룹이 없는 지사는 자기 지사만 본다. */
export const BRANCH_GROUPS = [
  ["금천", "남구로", "부평"],
  ["노원", "시흥", "하남"],
  ["금정", "안산"],
];

export function branchKey(name) {
  return shortBranch(name).replace(/\s*지사$/, "").replace(/\s+/g, "").trim();
}

export function branchGroupOf(branch) {
  const key = branchKey(branch);
  if (!key) return [];
  const group = BRANCH_GROUPS.find((g) => g.includes(key));
  return group ? [...group] : [key];
}

const TITLE_DOC_WORDS = new Set([
  "자격이력내역서", "노무제공내역서", "진찰요구서", "자료보완요청", "보완자료요청", "진료계획", "특진선택",
  "노무사님", "의무기록지", "장해통지서", "승인통지서", "반려요청서", "마이데이터", "정보공개청구서",
  "제증명발급신청서", "고용일용", "고용자격", "고용보험", "산재보험", "안내문", "공문", "팩스", "수신알림",
  "판정서", "결정통지서", "통지서", "소견서", "진단서", "재특진", "특진", "보완요청", "선택확인서",
]);

/**
 * 직원이 쓴 문서명 맨 앞의 이름.
 * - 맨 앞 한글 덩어리가 2~3자일 때만 이름으로 본다. 뒤에 '님' 이 붙어도 된다.
 * - '등 2명' 처럼 여러 명이면 쓰지 않는다.
 * - 쉼표로 나뉜 부분마다 앞 이름이 서로 다르면 쓰지 않는다.
 * 돌려주는 값: { name } 또는 null.
 */
export function extractTitleName(title) {
  const t = String(title || "").trim();
  if (!t) return null;
  const boundary = "(?=$|[\\s(\\d,，、（]|[^\\s가-힣])";
  const m = t.match(new RegExp("^([가-힣]+)" + boundary));
  if (!m) return null;
  let name = m[1];
  if (name.endsWith("님") && name.length >= 3) name = name.slice(0, -1);
  if (name.length < 2 || name.length > 3) return null;
  if (TITLE_DOC_WORDS.has(name)) return null;
  const rest = t.slice(m[0].length);
  if (/^\s*등/.test(rest) || /등\s*\d+\s*명/.test(t)) return null;
  const names = new Set([name]);
  for (const part of t.split(/[,，、]/).slice(1)) {
    const q = part.match(new RegExp("^\\s*([가-힣]+)" + boundary));
    if (!q) continue;
    let other = q[1];
    if (other.endsWith("님")) other = other.slice(0, -1);
    if (other.length < 2 || other.length > 3 || TITLE_DOC_WORDS.has(other)) continue;
    names.add(other);
  }
  if (names.size > 1) return null;
  return { name };
}

/** 직원이 쓴 문서명인지. 자동으로 붙지 않았거나(title_auto=false) 직원이 고쳤으면(title_manual) 직원이 쓴 것으로 본다. */
export function isEmployeeTitle(fax) {
  if (!String(fax?.title || "").trim()) return false;
  return fax?.title_manual === true || fax?.title_auto === false;
}

/** ERP 가 재해자를 잇지 못한 팩스인지. 답을 받은 적이 없으면(ERP 에 문서 없음) 한 번 확인한 뒤부터 본다. */
export function erpDidNotMatch(fax) {
  const match = String(fax?.erp_match || "").trim();
  if (match) return match !== "matched";
  return Boolean(fax?.first_checked_at);
}

/** 이름 조회 대상인지. */
export function titleNameLookupTarget(fax, bucheonId, nowMs) {
  if (!fax || isTrash(fax)) return false;
  if (!isEmployeeTitle(fax)) return false;
  if (isNoticeDoc(fax)) return false;
  if (!erpDidNotMatch(fax)) return false;
  const looked = fax.title_name_lookup_at ? Date.parse(fax.title_name_lookup_at) : NaN;
  if (Number.isFinite(looked) && nowMs - looked < TITLE_NAME_LOOKUP_TTL_MS) return false;
  const bucheon = isBucheonFax(fax, bucheonId);
  if (bucheon) {
    if (fax.staff_name_manual === true) return false;
    return isBlank(fax.staff_name);
  }
  if (fax.keyword_manual === true) return false;
  return isBlank(fax.keyword);
}

export function victimLookupQuery(name, branch, group) {
  const branches = (group && group.length ? group : [branchKey(branch)]).map(branchKey).filter(Boolean);
  return `name=${encodeURIComponent(String(name || ""))}&branch=${encodeURIComponent(branchKey(branch))}&group=${encodeURIComponent(branches.join(","))}`;
}

export function victimLookupUrl(intakeUrl, query) {
  const base = String(intakeUrl || "").replace(/\/api\/intake\/v1\/fax\/?$/, "").replace(/\/$/, "");
  return `${base}${VICTIM_LOOKUP_PATH}?${query}`;
}

/**
 * 조회 답에서 쓸 재해자. 정확히 한 명이고 담당자가 있을 때만.
 * 답 형식: { result: "unique"|"ambiguous"|"none", victim_name, victim_branch, staff_name }
 */
export function uniqueLookupVictim(body) {
  if (!body || body.result !== "unique") return null;
  const name = String(body.victim_name || "").trim();
  const staff = String(body.staff_name || "").trim();
  if (!name || !staff) return null;
  return { victim_name: name, victim_branch: String(body.victim_branch || "").trim(), staff_name: staff };
}

/**
 * 이름 조회로 채울 칸.
 * - 부천: 검색어 = 재해자 이름(다른 지사 재해자면 '이름(지사)'), 담당자 칸 = 담당자. 각각 빈 칸이고 직원이 손대지 않았을 때만.
 * - 다른 지사: 검색어 = 담당자. 빈 칸이고 keyword_manual 이 아닐 때만.
 */
export function titleNamePatches(fax, victim, faxBranch, bucheonId) {
  const out = { keyword: null, staff: null };
  if (!victim) return out;
  if (isBucheonFax(fax, bucheonId)) {
    out.keyword = victimKeywordPatch(fax, { victim_name: victim.victim_name, victim_branch: victim.victim_branch }, faxBranch);
    out.staff = staffNamePatch(fax, victim.staff_name);
  } else if (fax?.keyword_manual !== true) {
    out.keyword = keywordPatch(fax, victim.staff_name);
  }
  return out;
}

/** 이름 조회를 이어서 해도 되는 이번 실행 결과. ERP 오류·backoff·잠금 실패 뒤에는 하지 않는다. */
const TITLE_NAME_LOOKUP_AFTER = new Set(["", "no_candidates"]);

async function lookupStaffByTitleName(deps, { log, warn }) {
  const none = { title_name_lookups: 0, title_name_updated: 0 };
  if (!deps.secret || !deps.intakeUrl || !deps.listTitleNameCandidates) return none;
  const nowMs = deps.nowMs();
  let bucheonId = "";
  if (deps.getBucheonId) {
    try { bucheonId = String(await deps.getBucheonId() || ""); } catch (_) { bucheonId = ""; }
  }
  const checkpoint = await deps.getCheckpoint();
  if (!checkpoint || !checkpoint.cutoff) return none;
  const backoffMs = checkpoint.backoff_until ? Date.parse(checkpoint.backoff_until) : NaN;
  if (Number.isFinite(backoffMs) && backoffMs > nowMs) return none;
  if (deps.getTitleNameLookupState) {
    const st = await deps.getTitleNameLookupState();
    if (st && st.missing) return { ...none, title_name_skipped: "lookup_api_missing" };
  }
  const listed = await deps.listTitleNameCandidates(checkpoint.cutoff);
  if (failed(listed)) {
    // 기록 칸(마이그레이션)이 아직 없으면 조회하지 않는다.
    return { ...none, title_name_skipped: "not_ready" };
  }
  const giveUpBefore = nowMs - GIVE_UP_AFTER_MS;
  const targets = [];
  for (const fax of listed.rows || []) {
    if (!faxIsNewEnough(fax, checkpoint.cutoff)) continue;
    const first = fax.first_checked_at ? Date.parse(fax.first_checked_at) : NaN;
    if (Number.isFinite(first) && first < giveUpBefore) continue;
    if (!titleNameLookupTarget(fax, bucheonId, nowMs)) continue;
    const extracted = extractTitleName(fax.title);
    if (!extracted) continue;
    targets.push({ fax, name: extracted.name });
  }
  targets.sort((a, b) => Date.parse(a.fax.received_at) - Date.parse(b.fax.received_at));
  const batch = targets.slice(0, TITLE_NAME_LOOKUPS_PER_RUN);
  let lookups = 0;
  let updated = 0;
  const branchCache = new Map();
  const branchOf = async (clientId) => {
    if (!clientId || !deps.getBranchName) return "";
    if (!branchCache.has(clientId)) branchCache.set(clientId, String(await deps.getBranchName(clientId) || ""));
    return branchCache.get(clientId);
  };
  for (const { fax, name } of batch) {
    const id = String(fax.id);
    const branch = await branchOf(fax.client_id);
    const query = victimLookupQuery(name, branch, branchGroupOf(branch));
    const ts = Math.floor(deps.nowMs() / 1000);
    const signature = await signRawBody(deps.secret, ts, new TextEncoder().encode(query));
    let res;
    lookups += 1;
    try {
      res = await deps.lookupVictims(victimLookupUrl(deps.intakeUrl, query), signature);
    } catch (err) {
      const timeout = err && (err.name === "TimeoutError" || err.name === "AbortError");
      warn({ event: "fax_staff_title_name", warn: timeout ? "erp_timeout" : "erp_network", lookups });
      if (deps.setBackoff) await deps.setBackoff(iso(nowMs + ERP_BACKOFF_MS));
      return { title_name_lookups: lookups, title_name_updated: updated, title_name_skipped: timeout ? "erp_timeout" : "network" };
    }
    if (res && res.status === 404) {
      // 창구가 아직 없다. 조용히 건너뛰고, 한동안 다시 부르지 않는다. 이 팩스는 조회한 것으로 남기지 않는다.
      if (deps.saveTitleNameLookupMissing) await deps.saveTitleNameLookupMissing(iso(nowMs + VICTIM_LOOKUP_MISSING_TTL_MS));
      log({ event: "fax_staff_title_name", skipped: "lookup_api_missing", lookups });
      return { title_name_lookups: lookups, title_name_updated: updated, title_name_skipped: "lookup_api_missing" };
    }
    if (!res || !res.ok) {
      warn({ event: "fax_staff_title_name", warn: `erp_http_${(res && res.status) || "error"}`, lookups });
      if (deps.setBackoff) await deps.setBackoff(iso(nowMs + ERP_BACKOFF_MS));
      return { title_name_lookups: lookups, title_name_updated: updated, title_name_skipped: `http_${(res && res.status) || "error"}` };
    }
    // 답을 받았으면 결과와 상관없이 이 팩스는 다시 조회하지 않는다.
    if (deps.markTitleNameLookedUp) {
      const mk = await deps.markTitleNameLookedUp(id, iso(nowMs));
      if (failed(mk)) warn({ event: "fax_staff_title_name", warn: "mark_failed", fax_id: id });
    }
    const victim = uniqueLookupVictim(res.body);
    if (!victim) continue;
    // 저장 직전에 다시 읽어 그사이 직원이 쓴 값을 덮어쓰지 않는다.
    let current = fax;
    if (deps.getFaxes) {
      const got = await deps.getFaxes([id]);
      if (failed(got)) continue;
      current = (got.rows || []).find((f) => String(f.id) === id);
      if (!current || isTrash(current)) continue;
    }
    const patches = titleNamePatches(current, victim, branch, bucheonId);
    const bucheon = isBucheonFax(current, bucheonId);
    let wrote = false;
    if (patches.keyword && deps.saveKeyword) {
      const r = await deps.saveKeyword(id, { keyword: patches.keyword.keyword }, bucheon ? { bucheon: true } : undefined);
      if (failed(r)) { warn({ event: "fax_staff_title_name", warn: "save_failed", fax_id: id }); continue; }
      wrote = true;
    }
    if (patches.staff && deps.saveStaffName) {
      const r = await deps.saveStaffName(id, { staff_name: patches.staff.staff_name });
      if (failed(r)) { warn({ event: "fax_staff_title_name", warn: "save_failed", fax_id: id }); continue; }
      wrote = true;
    }
    if (wrote) updated += 1;
  }
  log({ event: "fax_staff_title_name", targets: targets.length, lookups, updated });
  return { title_name_lookups: lookups, title_name_updated: updated };
}
