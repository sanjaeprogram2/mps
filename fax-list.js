/* 팩스 수신함 목록 조회. 목록에는 file_data 를 넣지 않는다. */
(function (root) {
  const FAX_PAGE = 50;
  const FAX_COLS = "id,client_id,device_id,kind,from_number,pages,title,keyword,staff_name,file_name,file_path,size_bytes,source,folder,is_read,received_at";
  const FAX_COLS_MAIL = FAX_COLS + ",mail_from,mail_subject";
  const BILL_COLS = "id,device_id,month,mono,color,used_mono,used_color,over_mono,over_color,over_fee,base_fee,supply,first_reading";

  function cleanSearch(q) {
    return String(q || "").trim().replace(/[%_,.()]/g, " ").replace(/\s+/g, " ").trim();
  }

  function pageRange(page, size) {
    const p = Math.max(0, page | 0);
    const n = size || FAX_PAGE;
    const from = p * n;
    return { from, to: from + n - 1 };
  }

  function lastPage(total, size) {
    const n = size || FAX_PAGE;
    const t = Math.max(0, total | 0);
    if (!t) return 0;
    return Math.ceil(t / n) - 1;
  }

  function dayStart(ymd) {
    return ymd ? ymd + "T00:00:00+09:00" : "";
  }

  function dayEnd(ymd) {
    return ymd ? ymd + "T23:59:59.999+09:00" : "";
  }

  function kindOr(kind) {
    if (kind === "fax") return "kind.is.null,and(kind.neq.comwel,kind.neq.email,kind.neq.scan)";
    if (kind === "scan" || kind === "comwel" || kind === "email") return "kind.eq." + kind;
    return "";
  }

  function applyFaxFilters(query, opt) {
    const o = opt || {};
    let q = query;
    if (o.clientId) q = q.eq("client_id", o.clientId);
    if (o.folder === "inbox") q = q.or("folder.eq.inbox,folder.is.null");
    else if (o.folder === "archive" || o.folder === "trash") q = q.eq("folder", o.folder);
    const kind = kindOr(o.kind);
    if (kind) q = q.or(kind);
    const s = cleanSearch(o.q);
    if (s) {
      const cols = ["title", "keyword", "from_number", "file_name", "mail_from", "mail_subject"];
      if (o.staffSearch) cols.splice(2, 0, "staff_name");
      q = q.or(cols.map((c) => c + ".ilike.%" + s + "%").join(","));
    }
    if (o.from) q = q.gte("received_at", dayStart(o.from));
    if (o.to) q = q.lte("received_at", dayEnd(o.to));
    if (o.unread) q = q.eq("is_read", false);
    return q;
  }

  function faxKindKey(f) {
    if (f && f.kind === "comwel") return "comwel";
    if (f && f.kind === "email") return "email";
    if (f && f.kind === "scan") return "scan";
    return "fax";
  }

  function faxKindLabel(key) {
    return key === "comwel" ? "공단메일" : key === "email" ? "메일" : key === "scan" ? "스캔" : "팩스";
  }

  const api = {
    FAX_PAGE,
    FAX_COLS,
    FAX_COLS_MAIL,
    BILL_COLS,
    cleanSearch,
    pageRange,
    lastPage,
    dayStart,
    dayEnd,
    applyFaxFilters,
    faxKindKey,
    faxKindLabel,
  };
  root.FaxList = api;
})(globalThis);
