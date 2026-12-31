import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  syncStaffKeywords,
  buildBucheonFaxTitle,
  bucheonTitlePatch,
  bucheonDisplayName,
  cleanHospitalName,
  isKindOnlyTitle,
  buildFaxTitle,
} from "../supabase/functions/_shared/fax-staff.js";

const SECRET = "test-secret";
const NOW = "2026-12-31T03:00:00.000Z";
const BUCHEON = "bucheon-id";
const BRANCH = "공정노무법인 부천지사";

// 12/31 대표 지시로 바꾼 부천 문서명 가운데 ERP 에 결과가 있는 26건.
// item 은 운영 ERP 가 /fax/results 에서 만드는 것과 같은 항목(읽기 전용으로 다시 계산).
// old_title 은 바꾸기 전 문서명, expected 는 지금 운영 문서명(정답). 2건(445630ce, a3bb... 중 ERP 에 있는 445630ce)은 그때 바꾸지 않은 건.
const SAMPLES = [
  {"id": "da1d713d", "old_title": "소견서", "old_title_auto": false, "expected": "이상용 소견서", "item": {"mps_doc_id": "da1d713d-30f7-44ab-8548-110114b0abb1", "match": "unclassified", "victim_name": "", "doc_kind": "소견서", "victim_branch": "", "doc_branch": "부천지사", "insurance": "", "doc_sub": "", "exam_type": "", "disease": "", "exam_hospital": "", "title_suggestion": "소견서"}},
  {"id": "d6ba4594", "old_title": "자격이력내역서", "old_title_auto": false, "expected": "김정수 산재보험", "item": {"mps_doc_id": "d6ba4594-f764-486f-874c-b4b3eef1beb2", "match": "matched", "victim_name": "김정수", "doc_kind": "고용보험 자격이력", "victim_branch": "부천지사", "doc_branch": "부천지사", "insurance": "", "doc_sub": "자격이력", "exam_type": "", "disease": "", "exam_hospital": "", "title_suggestion": "김정수 고용보험"}},
  {"id": "011eb052", "old_title": "자격이력내역서", "old_title_auto": false, "expected": "김정수 고용보험", "item": {"mps_doc_id": "011eb052-c262-4fa1-9078-792b963e2793", "match": "matched", "victim_name": "김정수", "doc_kind": "고용보험 자격이력", "victim_branch": "부천지사", "doc_branch": "부천지사", "insurance": "", "doc_sub": "자격이력", "exam_type": "", "disease": "", "exam_hospital": "", "title_suggestion": "김정수 고용보험"}},
  {"id": "90813846", "old_title": "노무제공내역서", "old_title_auto": false, "expected": "김정수 일용근로노무제공내역", "item": {"mps_doc_id": "90813846-9289-4c48-a172-3b0af749e6bf", "match": "matched", "victim_name": "김정수", "doc_kind": "일용근로·노무제공내역서", "victim_branch": "부천지사", "doc_branch": "부천지사", "insurance": "", "doc_sub": "일용근로", "exam_type": "", "disease": "", "exam_hospital": "", "title_suggestion": "김정수 일용근로노무제공내역"}},
  {"id": "4098c8c5", "old_title": "노무제공내역서", "old_title_auto": false, "expected": "김정수 일용근로노무제공내역", "item": {"mps_doc_id": "4098c8c5-8afb-48bb-8de2-1fc104226967", "match": "matched", "victim_name": "김정수", "doc_kind": "일용근로·노무제공내역서", "victim_branch": "부천지사", "doc_branch": "부천지사", "insurance": "", "doc_sub": "일용근로", "exam_type": "", "disease": "", "exam_hospital": "", "title_suggestion": "김정수 일용근로노무제공내역"}},
  {"id": "4c4973da", "old_title": "진찰요구서", "old_title_auto": false, "expected": "손성건 난청 재특진 가톨릭대학교의정부성모병원", "item": {"mps_doc_id": "4c4973da-0fb5-426a-b094-da1b6bb98eed", "match": "matched", "victim_name": "손성건", "doc_kind": "특별진찰요구서", "victim_branch": "부천지사", "doc_branch": "부천지사", "insurance": "", "doc_sub": "", "exam_type": "재특진", "disease": "난청", "exam_hospital": "가톨릭대학교의정부성모병원(031-820-3416)", "title_suggestion": "손성건 난청 재특진 가톨릭대학교의정부성모병원(031-820-3416)"}},
  {"id": "d97dcfa2", "old_title": "처리결과알림", "old_title_auto": false, "expected": "장현규 장해급여 처리결과알림", "item": {"mps_doc_id": "d97dcfa2-ef76-47b0-9953-57d6ccfdd793", "match": "matched", "victim_name": "장현규", "doc_kind": "결정통지서", "victim_branch": "부천지사", "doc_branch": "부천지사", "insurance": "", "doc_sub": "", "exam_type": "", "disease": "", "exam_hospital": "", "title_suggestion": "장현규 결정통지서"}},
  {"id": "16081943", "old_title": "진찰요구서", "old_title_auto": false, "expected": "정화 난청특진 비에스코아이비인후과병원", "item": {"mps_doc_id": "16081943-f047-4017-afe4-b47576cb1b32", "match": "matched", "victim_name": "정화", "doc_kind": "특별진찰요구서", "victim_branch": "부천지사", "doc_branch": "부천지사", "insurance": "", "doc_sub": "", "exam_type": "난청특진", "disease": "난청", "exam_hospital": "비에스코아이비인후과병원(02-1833-2320)", "title_suggestion": "정화 난청특진 비에스코아이비인후과병원(02-1833-2320)"}},
  {"id": "896dbb46", "old_title": "진찰요구서", "old_title_auto": false, "expected": "이원희 난청 재특진 인제대학교상계백병원", "item": {"mps_doc_id": "896dbb46-672e-4e51-9398-819ad2f96b30", "match": "matched", "victim_name": "이원희", "doc_kind": "특별진찰요구서", "victim_branch": "부천지사", "doc_branch": "부천지사", "insurance": "", "doc_sub": "", "exam_type": "재특진", "disease": "난청", "exam_hospital": "인제대학교상계백병원(02-950-1402)", "title_suggestion": "이원희 난청 재특진 인제대학교상계백병원(02-950-1402)"}},
  {"id": "7f124fbc", "old_title": "진찰요구서", "old_title_auto": false, "expected": "권태준 COPD 특진 안산병원", "item": {"mps_doc_id": "7f124fbc-2bc8-4a41-882a-16c69ad29479", "match": "matched", "victim_name": "권태준", "doc_kind": "COPD 특별진찰요구서", "victim_branch": "부천지사", "doc_branch": "부천지사", "insurance": "", "doc_sub": "", "exam_type": "COPD 특진", "disease": "COPD", "exam_hospital": "안산병원(031-500-1130)", "title_suggestion": "권태준 COPD 특진 안산병원(031-500-1130)"}},
  {"id": "0659ad95", "old_title": "노무제공내역서, 자격이력내역서", "old_title_auto": false, "expected": "김관재(금천) 일용근로노무제공내역, 김관재(금천) 고용보험, 김관재(금천) 산재보험", "item": {"mps_doc_id": "0659ad95-9ef3-4a24-a373-c524153294ff", "match": "matched", "victim_name": "김관재", "doc_kind": "일용근로·노무제공내역서", "victim_branch": "금천지사", "doc_branch": "부천지사", "insurance": "", "doc_sub": "일용근로", "exam_type": "", "disease": "", "exam_hospital": "", "title_suggestion": "김관재(금천지사) 일용근로노무제공내역"}},
  {"id": "deafcb9d", "old_title": "자격이력내역서", "old_title_auto": false, "expected": "이동열 산재보험", "item": {"mps_doc_id": "deafcb9d-83b2-4ad9-8102-d420500363ba", "match": "matched", "victim_name": "이동열", "doc_kind": "고용보험 자격이력", "victim_branch": "부천지사", "doc_branch": "부천지사", "insurance": "", "doc_sub": "자격이력", "exam_type": "", "disease": "", "exam_hospital": "", "title_suggestion": "이동열 고용보험"}},
  {"id": "12139e06", "old_title": "노무제공내역서", "old_title_auto": false, "expected": "이동열 일용근로노무제공내역", "item": {"mps_doc_id": "12139e06-1af2-4eef-8bc1-75af65ad808b", "match": "matched", "victim_name": "이동열", "doc_kind": "일용근로·노무제공내역서", "victim_branch": "부천지사", "doc_branch": "부천지사", "insurance": "", "doc_sub": "일용근로", "exam_type": "", "disease": "", "exam_hospital": "", "title_suggestion": "이동열 일용근로노무제공내역"}},
  {"id": "c6f7b53f", "old_title": "노무제공내역서", "old_title_auto": false, "expected": "이동열 일용근로노무제공내역", "item": {"mps_doc_id": "c6f7b53f-70a4-4b5f-86d7-cab158bc1b3e", "match": "matched", "victim_name": "이동열", "doc_kind": "일용근로·노무제공내역서", "victim_branch": "부천지사", "doc_branch": "부천지사", "insurance": "", "doc_sub": "일용근로", "exam_type": "", "disease": "", "exam_hospital": "", "title_suggestion": "이동열 일용근로노무제공내역"}},
  {"id": "a15896e1", "old_title": "자격이력내역서", "old_title_auto": false, "expected": "이동열 고용보험", "item": {"mps_doc_id": "a15896e1-6ef9-41dd-947b-827f4bdbe098", "match": "matched", "victim_name": "이동열", "doc_kind": "고용보험 자격이력", "victim_branch": "부천지사", "doc_branch": "부천지사", "insurance": "", "doc_sub": "자격이력", "exam_type": "", "disease": "", "exam_hospital": "", "title_suggestion": "이동열 고용보험"}},
  {"id": "69113e3c", "old_title": "자격이력내역서", "old_title_auto": true, "expected": "김희건 산재보험", "item": {"mps_doc_id": "69113e3c-2d68-4669-a0de-d16cad0f7d23", "match": "matched", "victim_name": "김희건", "doc_kind": "고용보험 자격이력", "victim_branch": "부천지사", "doc_branch": "부천지사", "insurance": "", "doc_sub": "자격이력", "exam_type": "", "disease": "", "exam_hospital": "", "title_suggestion": "김희건 고용보험"}},
  {"id": "1f6bcb29", "old_title": "노무제공내역서", "old_title_auto": true, "expected": "김희건 일용근로노무제공내역", "item": {"mps_doc_id": "1f6bcb29-7719-4a08-a85e-1adb51bdda7b", "match": "matched", "victim_name": "김희건", "doc_kind": "일용근로·노무제공내역서", "victim_branch": "부천지사", "doc_branch": "부천지사", "insurance": "", "doc_sub": "일용근로", "exam_type": "", "disease": "", "exam_hospital": "", "title_suggestion": "김희건 일용근로노무제공내역"}},
  {"id": "3cdc7ef8", "old_title": "노무제공내역서", "old_title_auto": false, "expected": "한옥자 일용근로노무제공내역", "item": {"mps_doc_id": "3cdc7ef8-119a-4bc8-99c6-dfb8d253c186", "match": "unclassified", "victim_name": "", "doc_kind": "일용근로·노무제공내역서", "victim_branch": "", "doc_branch": "부천지사", "insurance": "", "doc_sub": "일용근로", "exam_type": "", "disease": "", "exam_hospital": "", "title_suggestion": "일용근로노무제공내역"}},
  {"id": "140ed097", "old_title": "자격이력내역서", "old_title_auto": true, "expected": "한옥자 산재보험", "item": {"mps_doc_id": "140ed097-9107-4395-b250-a56438b043dd", "match": "matched", "victim_name": "한옥자", "doc_kind": "고용보험 자격이력", "victim_branch": "부천지사", "doc_branch": "부천지사", "insurance": "", "doc_sub": "자격이력", "exam_type": "", "disease": "", "exam_hospital": "", "title_suggestion": "한옥자 고용보험"}},
  {"id": "9999d635", "old_title": "자격이력내역서", "old_title_auto": true, "expected": "한옥자 고용보험", "item": {"mps_doc_id": "9999d635-7e83-4565-924d-17f8c28ba7a4", "match": "matched", "victim_name": "한옥자", "doc_kind": "고용보험 자격이력", "victim_branch": "부천지사", "doc_branch": "부천지사", "insurance": "", "doc_sub": "자격이력", "exam_type": "", "disease": "", "exam_hospital": "", "title_suggestion": "한옥자 고용보험"}},
  {"id": "1a66c210", "old_title": "자격이력내역서", "old_title_auto": true, "expected": "김희건 고용보험", "item": {"mps_doc_id": "1a66c210-897a-4de8-a27b-62b4c8168632", "match": "matched", "victim_name": "김희건", "doc_kind": "자격이력내역서", "victim_branch": "부천지사", "doc_branch": "부천지사", "insurance": "", "doc_sub": "자격이력", "exam_type": "", "disease": "", "exam_hospital": "", "title_suggestion": "김희건 고용보험"}},
  {"id": "d7f6824f", "old_title": "노무제공내역서", "old_title_auto": true, "expected": "한옥자 일용근로노무제공내역", "item": {"mps_doc_id": "d7f6824f-a162-4750-ac1f-d724af3b094f", "match": "matched", "victim_name": "한옥자", "doc_kind": "일용근로·노무제공내역서", "victim_branch": "부천지사", "doc_branch": "부천지사", "insurance": "", "doc_sub": "일용근로", "exam_type": "", "disease": "", "exam_hospital": "", "title_suggestion": "한옥자 일용근로노무제공내역"}},
  {"id": "6e037b43", "old_title": "노무제공내역서", "old_title_auto": true, "expected": "김희건 일용근로노무제공내역", "item": {"mps_doc_id": "6e037b43-c43b-4e71-93ef-2c744262cd6b", "match": "matched", "victim_name": "김희건", "doc_kind": "일용근로·노무제공내역서", "victim_branch": "부천지사", "doc_branch": "부천지사", "insurance": "", "doc_sub": "일용근로", "exam_type": "", "disease": "", "exam_hospital": "", "title_suggestion": "김희건 일용근로노무제공내역"}},
  {"id": "445630ce", "old_title": "자료보완요청", "old_title_auto": false, "expected": null, "item": {"mps_doc_id": "445630ce-03f0-4af0-b296-9d54095280c0", "match": "unclassified", "victim_name": "", "doc_kind": "보완요청", "victim_branch": "", "doc_branch": "부천지사", "insurance": "", "doc_sub": "", "exam_type": "", "disease": "", "exam_hospital": "", "title_suggestion": "보완요청"}},
  {"id": "8b1de853", "old_title": "자료보완요청", "old_title_auto": true, "expected": "김송학 소음성난청 보완요청", "item": {"mps_doc_id": "8b1de853-8f51-4467-904a-fe1200e2bd9d", "match": "matched", "victim_name": "김송학", "doc_kind": "기타 안내문", "victim_branch": "부천지사", "doc_branch": "부천지사", "insurance": "", "doc_sub": "", "exam_type": "", "disease": "", "exam_hospital": "", "title_suggestion": "김송학 기타 안내문"}},
  {"id": "4a60005d", "old_title": "소견서", "old_title_auto": true, "expected": "윤화영 추가상병소견서", "item": {"mps_doc_id": "4a60005d-3352-48a5-a9af-1b6716515aee", "match": "matched", "victim_name": "윤화영", "doc_kind": "소견서", "victim_branch": "부천지사", "doc_branch": "부천지사", "insurance": "", "doc_sub": "", "exam_type": "", "disease": "", "exam_hospital": "", "title_suggestion": "윤화영 소견서"}},
];

const isCombinedTitleForTest = (t) => /[,，、]/.test(String(t || ""));

describe("부천 문서명 규칙: 오늘 예시", () => {
  const results = SAMPLES.map((s) => {
    const built = buildBucheonFaxTitle(s.item, BRANCH);
    return { ...s, built };
  });

  it("ERP 항목으로 만든 문서명은 정답과 같거나, 확실하지 않아 비워 둔다", () => {
    for (const r of results) {
      if (!r.built) continue;
      if (isCombinedTitleForTest(r.old_title)) continue;
      if (r.expected == null) {
        assert.fail(r.id + " 바꾸지 않은 건에 문서명을 만들었다: " + r.built);
      }
      assert.equal(r.built, r.expected, r.id + " 정답과 다름");
    }
  });

  it("일용근로·특진은 정답과 같다", () => {
    const want = {
      "90813846": "김정수 일용근로노무제공내역",
      "4098c8c5": "김정수 일용근로노무제공내역",
      "12139e06": "이동열 일용근로노무제공내역",
      "c6f7b53f": "이동열 일용근로노무제공내역",
      "1f6bcb29": "김희건 일용근로노무제공내역",
      "d7f6824f": "한옥자 일용근로노무제공내역",
      "6e037b43": "김희건 일용근로노무제공내역",
      "4c4973da": "손성건 난청 재특진 가톨릭대학교의정부성모병원",
      "16081943": "정화 난청특진 비에스코아이비인후과병원",
      "896dbb46": "이원희 난청 재특진 인제대학교상계백병원",
      "7f124fbc": "권태준 COPD 특진 안산병원",
    };
    for (const [id, title] of Object.entries(want)) {
      const r = results.find((x) => x.id === id);
      assert.ok(r, id);
      assert.equal(r.built, title, id);
    }
  });

  it("보험 구분이 없는 자격이력은 고용으로 단정하지 않고 비워 둔다", () => {
    for (const id of ["d6ba4594", "011eb052", "deafcb9d", "a15896e1", "69113e3c", "140ed097", "9999d635", "1a66c210"]) {
      const r = results.find((x) => x.id === id);
      assert.equal(r.item.insurance, "", id);
      assert.equal(r.built, "", id);
    }
  });

  it("연결되지 않은 재해자, 추가상병 여부를 모르는 소견서, 결정내용 없는 결정통지서, 내용 모르는 보완요청은 비워 둔다", () => {
    for (const id of ["da1d713d", "3cdc7ef8", "4a60005d", "d97dcfa2", "8b1de853", "445630ce"]) {
      const r = results.find((x) => x.id === id);
      assert.equal(r.built, "", id);
    }
  });

  it("여러 문서가 묶인 김관재 건은 문서 종류만 하나라서 바꾸지 않는다", () => {
    const r = results.find((x) => x.id === "0659ad95");
    assert.equal(r.old_title, "노무제공내역서, 자격이력내역서");
    assert.equal(r.built, "김관재(금천) 일용근로노무제공내역");
    assert.equal(bucheonTitlePatch({ title: r.old_title, title_auto: true }, r.item, BRANCH, { manualColumn: true }), null);
  });
});

describe("부천 문서명 규칙: 항목별", () => {
  const base = { match: "matched", victim_name: "홍길동", victim_branch: "부천지사", doc_branch: "부천지사" };

  it("자격이력은 insurance 로 고용보험·산재보험을 가른다", () => {
    assert.equal(buildBucheonFaxTitle({ ...base, doc_kind: "고용보험 자격이력", doc_sub: "자격이력", insurance: "산재" }, BRANCH), "홍길동 산재보험");
    assert.equal(buildBucheonFaxTitle({ ...base, doc_kind: "자격이력내역서", doc_sub: "자격이력", insurance: "고용" }, BRANCH), "홍길동 고용보험");
    assert.equal(buildBucheonFaxTitle({ ...base, doc_kind: "고용보험 자격이력", doc_sub: "자격이력", insurance: "" }, BRANCH), "");
  });

  it("다른 지사 재해자는 짧은 지사명을 붙이고 부천 재해자는 붙이지 않는다", () => {
    assert.equal(bucheonDisplayName({ victim_name: "김관재", victim_branch: "금천지사", doc_branch: "부천지사" }, BRANCH), "김관재(금천)");
    assert.equal(bucheonDisplayName({ victim_name: "김정수", victim_branch: "부천지사", doc_branch: "부천지사" }, BRANCH), "김정수");
    assert.equal(buildBucheonFaxTitle({ ...base, victim_name: "김관재", victim_branch: "금천지사", doc_sub: "자격이력", insurance: "고용" }, BRANCH), "김관재(금천) 고용보험");
  });

  it("특진은 병원 전화번호와 근로복지공단을 빼고, 난청특진·COPD 특진은 상병명을 생략한다", () => {
    assert.equal(cleanHospitalName("근로복지공단 안산병원(031-500-1130)"), "안산병원");
    assert.equal(cleanHospitalName("부천우리병원 (032-123-4567)"), "부천우리병원");
    assert.equal(buildBucheonFaxTitle({ ...base, victim_name: "권희철", doc_kind: "특별진찰요구서", exam_type: "난청특진", disease: "난청", exam_hospital: "부천우리병원(032-111-2222)" }, BRANCH), "권희철 난청특진 부천우리병원");
    assert.equal(buildBucheonFaxTitle({ ...base, doc_kind: "업무관련성 특진요구서", exam_type: "업관", disease: "난청", exam_hospital: "순천병원" }, BRANCH), "홍길동 난청 업관 순천병원");
    assert.equal(buildBucheonFaxTitle({ ...base, doc_kind: "특별진찰요구서", exam_type: "재특진", disease: "난청", exam_hospital: "" }, BRANCH), "");
    assert.equal(buildBucheonFaxTitle({ ...base, doc_kind: "특별진찰요구서", exam_type: "" }, BRANCH), "");
  });

  it("소견서·결정통지서·보완요청은 내용을 알 때만 쓴다", () => {
    assert.equal(buildBucheonFaxTitle({ ...base, victim_name: "윤화영", doc_kind: "추가상병 소견서" }, BRANCH), "윤화영 추가상병소견서");
    assert.equal(buildBucheonFaxTitle({ ...base, doc_kind: "소견서", doc_detail: "산업재해보상보험 추가상병 소견서" }, BRANCH), "홍길동 추가상병소견서");
    assert.equal(buildBucheonFaxTitle({ ...base, doc_kind: "소견서", doc_detail: "요양급여신청 소견서" }, BRANCH), "홍길동 소견서");
    assert.equal(buildBucheonFaxTitle({ ...base, doc_kind: "소견서" }, BRANCH), "");
    assert.equal(buildBucheonFaxTitle({ ...base, victim_name: "홍철호", doc_kind: "결정통지서", decision: "휴업급여" }, BRANCH), "홍철호 휴업급여 결정통지서");
    assert.equal(buildBucheonFaxTitle({ ...base, doc_kind: "결정통지서", decision: "" }, BRANCH), "");
    assert.equal(buildBucheonFaxTitle({ ...base, victim_name: "김송학", doc_kind: "보완요청", doc_detail: "소음성난청" }, BRANCH), "김송학 소음성난청 보완요청");
    assert.equal(buildBucheonFaxTitle({ ...base, doc_kind: "보완요청" }, BRANCH), "");
  });

  it("이름 없음, matched 아님, 종류 불명이면 만들지 않는다", () => {
    assert.equal(buildBucheonFaxTitle({ ...base, victim_name: "", doc_sub: "일용근로" }, BRANCH), "");
    assert.equal(buildBucheonFaxTitle({ ...base, match: "unclassified", doc_sub: "일용근로" }, BRANCH), "");
    assert.equal(buildBucheonFaxTitle({ ...base, doc_kind: "기타 안내문" }, BRANCH), "");
    assert.equal(buildBucheonFaxTitle({ ...base, doc_kind: "" }, BRANCH), "");
    assert.equal(buildBucheonFaxTitle({ ...base, doc_kind: "진단서" }, BRANCH), "홍길동 진단서");
  });

  it("title_suggestion 은 쓰지 않는다", () => {
    assert.equal(buildBucheonFaxTitle({ ...base, doc_kind: "고용보험 자격이력", doc_sub: "자격이력", insurance: "", title_suggestion: "홍길동 고용보험" }, BRANCH), "");
  });
});

describe("부천 문서명 규칙: 바꿀 수 있는 문서명", () => {
  const item = { match: "matched", victim_name: "한옥자", victim_branch: "부천지사", doc_branch: "부천지사", doc_kind: "일용근로·노무제공내역서", doc_sub: "일용근로" };

  it("빈 문서명은 채운다", () => {
    assert.deepEqual(bucheonTitlePatch({ title: "" }, item, BRANCH, { manualColumn: true }), { title: "한옥자 일용근로노무제공내역", title_auto: true, previous: "" });
    assert.deepEqual(bucheonTitlePatch({ title: null }, item, BRANCH, { manualColumn: false }), { title: "한옥자 일용근로노무제공내역", title_auto: true, previous: "" });
  });

  it("자동으로 붙은 문서 종류만 있는 문서명은 바꾼다", () => {
    assert.equal(bucheonTitlePatch({ title: "노무제공내역서", title_auto: true }, item, BRANCH, { manualColumn: true }).title, "한옥자 일용근로노무제공내역");
    assert.equal(isKindOnlyTitle("본인부담 치료비 통지서", "김홍광"), true);
  });

  it("title_auto 가 아니거나, 직원이 고쳤거나, 이름이 이미 있거나, 목록에 없는 문서명은 바꾸지 않는다", () => {
    assert.equal(bucheonTitlePatch({ title: "노무제공내역서", title_auto: false }, item, BRANCH, { manualColumn: true }), null);
    assert.equal(bucheonTitlePatch({ title: "노무제공내역서", title_auto: true, title_manual: true }, item, BRANCH, { manualColumn: true }), null);
    assert.equal(bucheonTitlePatch({ title: "", title_manual: true }, item, BRANCH, { manualColumn: true }), null);
    assert.equal(bucheonTitlePatch({ title: "한옥자 일용근로노무제공내역", title_auto: true }, item, BRANCH, { manualColumn: true }), null);
    assert.equal(bucheonTitlePatch({ title: "직원이 쓴 제목", title_auto: true }, item, BRANCH, { manualColumn: true }), null);
    assert.equal(bucheonTitlePatch({ title: "노무제공내역서, 자격이력내역서", title_auto: true }, item, BRANCH, { manualColumn: true }), null);
  });

  it("title_manual 칸이 없으면 비어 있지 않은 문서명은 바꾸지 않는다", () => {
    assert.equal(bucheonTitlePatch({ title: "노무제공내역서", title_auto: true }, item, BRANCH, { manualColumn: false }), null);
  });
});

function harness(opts = {}) {
  const faxes = new Map((opts.faxes || []).map((f) => [f.id, { folder: "inbox", keyword: "", title: "", client_id: "other", staff_name: "", staff_name_manual: false, keyword_manual: false, title_auto: false, title_learned: false, ...f }]));
  const calls = { urls: [], titles: [], bucheonTitles: [], patterns: [] };
  let checkpoint = { since: "2026-12-31T00:00:00.000Z", cutoff: "2026-12-30T00:00:00.000Z", erp_lookback_days: 2, ...(opts.checkpoint || {}) };
  const deps = {
    secret: SECRET,
    intakeUrl: "https://erp.example/api/intake/v1/fax",
    nowMs: () => Date.parse(opts.now || NOW),
    nowIso: () => new Date(Date.parse(opts.now || NOW)).toISOString(),
    log: () => {},
    warn: () => {},
    isHoliday: async () => ({ holiday: false }),
    acquireLock: async () => ({ acquired: true }),
    releaseLock: async () => ({}),
    getCheckpoint: async () => checkpoint,
    saveCheckpoint: async (row) => { checkpoint = { ...checkpoint, ...row }; return {}; },
    getBucheonId: async () => BUCHEON,
    listCandidates: async (cutoff) => ({
      rows: [...faxes.values()].filter((f) => Date.parse(f.received_at) >= Date.parse(cutoff))
        .filter((f) => !String(f.keyword || "").trim() || !String(f.title || "").trim() || (f.client_id === BUCHEON && !f.staff_name_manual && !String(f.staff_name || "").trim()))
        .map((f) => ({ ...f })),
    }),
    getResults: async (url) => {
      calls.urls.push(url);
      return { ok: true, status: 200, body: { items: opts.items || [], next_since: opts.next_since || "2026-12-31T02:50:00Z" } };
    },
    getFaxes: async (ids) => ({ rows: ids.filter((id) => faxes.has(id)).map((id) => ({ ...faxes.get(id) })) }),
    getBranchName: async (id) => id === BUCHEON ? BRANCH : "시흥지사",
    loadPatterns: async () => opts.patterns || [],
    savePattern: async (k, s) => { calls.patterns.push([k, s]); return {}; },
    markLearned: async () => ({}),
    saveKeyword: async (id, patch) => { const f = faxes.get(id); if (!String(f.keyword || "").trim()) f.keyword = patch.keyword; return {}; },
    saveStaffName: async (id, patch) => { const f = faxes.get(id); if (!String(f.staff_name || "").trim() && !f.staff_name_manual) f.staff_name = patch.staff_name; return {}; },
    saveTitle: async (id, patch) => {
      const f = faxes.get(id);
      calls.titles.push({ id, patch });
      if (String(f.title || "").trim()) return {};
      f.title = patch.title; f.title_auto = true;
      return {};
    },
    titleManualReady: opts.manualColumn !== false,
    saveBucheonTitle: async (id, patch, previous, opt) => {
      const f = faxes.get(id);
      calls.bucheonTitles.push({ id, patch, previous });
      if (f.title_manual) return {};
      if (String(f.title || "").trim() !== String(previous || "").trim()) return {};
      if (previous && (!opt || !opt.manualColumn || f.title_auto !== true)) return {};
      if (opts.raceTitle && opts.raceTitle[id] !== undefined) { f.title = opts.raceTitle[id]; return {}; }
      f.title = patch.title; f.title_auto = true;
      return {};
    },
    markChecked: async () => ({}),
    setBackoff: async () => ({}),
    saveScan: async () => ({}),
    saveRecheckAt: async () => ({}),
    saveErpAnswers: async () => ({}),
  };
  return { deps, calls, faxes };
}

const daily = (id, extra = {}) => ({
  mps_doc_id: id, match: "matched", staff_name: "강제민", victim_name: "한옥자", victim_branch: "부천지사", doc_branch: "부천지사",
  doc_kind: "일용근로·노무제공내역서", doc_sub: "일용근로", insurance: "", exam_type: "", disease: "", exam_hospital: "",
  title_suggestion: "한옥자 일용근로노무제공내역", updated_at: "2026-12-31T02:00:00Z", ...extra,
});

describe("부천 문서명 규칙: 동기화", () => {
  it("부천 자동 문서명이 문서 종류만이면 규칙대로 바꾸고, 검색어·담당자는 그대로 둔다", async () => {
    const h = harness({
      faxes: [{ id: "b", client_id: BUCHEON, keyword: "", staff_name: "강제민", title: "노무제공내역서", title_auto: true, received_at: "2026-12-31T01:00:00Z" }],
      items: [daily("b")],
    });
    await syncStaffKeywords(h.deps);
    assert.equal(h.faxes.get("b").title, "한옥자 일용근로노무제공내역");
    assert.equal(h.faxes.get("b").keyword, "한옥자");
    assert.equal(h.faxes.get("b").staff_name, "강제민");
    assert.equal(h.calls.urls.length, 1);
    assert.match(h.calls.urls[0], /limit=15/);
  });

  it("부천 빈 문서명도 규칙으로 채운다", async () => {
    const h = harness({
      faxes: [{ id: "b", client_id: BUCHEON, received_at: "2026-12-31T01:00:00Z" }],
      items: [daily("b", { victim_name: "김관재", victim_branch: "금천지사" })],
    });
    await syncStaffKeywords(h.deps);
    assert.equal(h.faxes.get("b").title, "김관재(금천) 일용근로노무제공내역");
  });

  it("직원이 고친 문서명과 title_auto 가 아닌 문서명은 바꾸지 않는다", async () => {
    const h = harness({
      faxes: [
        { id: "m", client_id: BUCHEON, keyword: "한옥자", staff_name: "강제민", title: "노무제공내역서", title_auto: true, title_manual: true, received_at: "2026-12-31T01:00:00Z" },
        { id: "s", client_id: BUCHEON, keyword: "한옥자", staff_name: "강제민", title: "노무제공내역서", title_auto: false, received_at: "2026-12-31T01:01:00Z" },
        { id: "n", client_id: BUCHEON, keyword: "한옥자", staff_name: "강제민", title: "한옥자 노무제공", title_auto: true, received_at: "2026-12-31T01:02:00Z" },
      ],
      items: [daily("m"), daily("s"), daily("n")],
    });
    await syncStaffKeywords(h.deps);
    assert.equal(h.faxes.get("m").title, "노무제공내역서");
    assert.equal(h.faxes.get("s").title, "노무제공내역서");
    assert.equal(h.faxes.get("n").title, "한옥자 노무제공");
    assert.equal(h.calls.bucheonTitles.length, 0);
  });

  it("읽는 사이 문서명이 바뀌면 저장하지 않는다(현재 값 조건)", async () => {
    const h = harness({
      faxes: [{ id: "b", client_id: BUCHEON, keyword: "", staff_name: "강제민", title: "노무제공내역서", title_auto: true, received_at: "2026-12-31T01:00:00Z" }],
      items: [daily("b")],
      raceTitle: { b: "직원이 방금 쓴 문서명" },
    });
    await syncStaffKeywords(h.deps);
    assert.equal(h.calls.bucheonTitles[0].previous, "노무제공내역서");
    assert.equal(h.faxes.get("b").title, "직원이 방금 쓴 문서명");
  });

  it("확실하지 않으면 부천 자동 문서명을 그대로 둔다(보험 구분 없는 자격이력)", async () => {
    const h = harness({
      faxes: [{ id: "b", client_id: BUCHEON, keyword: "김희건", staff_name: "남성찬", title: "자격이력내역서", title_auto: true, received_at: "2026-12-31T01:00:00Z" }],
      items: [daily("b", { victim_name: "김희건", doc_kind: "고용보험 자격이력", doc_sub: "자격이력", insurance: "", title_suggestion: "김희건 고용보험" })],
    });
    await syncStaffKeywords(h.deps);
    assert.equal(h.faxes.get("b").title, "자격이력내역서");
  });

  it("title_manual 칸이 없으면 부천의 비어 있지 않은 자동 문서명은 바꾸지 않는다", async () => {
    const h = harness({
      manualColumn: false,
      faxes: [{ id: "b", client_id: BUCHEON, keyword: "한옥자", staff_name: "강제민", title: "노무제공내역서", title_auto: true, received_at: "2026-12-31T01:00:00Z" }],
      items: [daily("b")],
    });
    await syncStaffKeywords(h.deps);
    assert.equal(h.faxes.get("b").title, "노무제공내역서");
  });

  it("다른 지사는 빈 문서명만 기존 방식으로 채우고, 문서 종류만 있는 문서명은 그대로 둔다", async () => {
    const h = harness({
      faxes: [
        { id: "e", client_id: "other", received_at: "2026-12-31T01:00:00Z" },
        { id: "k", client_id: "other", keyword: "강제민", title: "노무제공내역서", title_auto: true, received_at: "2026-12-31T01:01:00Z" },
      ],
      items: [daily("e"), daily("k")],
    });
    await syncStaffKeywords(h.deps);
    assert.equal(h.faxes.get("e").title, buildFaxTitle(daily("e"), "시흥지사", []));
    assert.equal(h.faxes.get("e").keyword, "강제민");
    assert.equal(h.faxes.get("k").title, "노무제공내역서");
    assert.equal(h.calls.bucheonTitles.some((c) => c.id !== "e" && c.id !== "k"), false);
    assert.equal(h.calls.bucheonTitles.length, 0);
  });

  it("부천에서 직원이 쓴 문서명은 계속 학습 대상이다", async () => {
    const h = harness({
      faxes: [{ id: "b", client_id: BUCHEON, keyword: "", staff_name: "강제민", title: "한옥자 진단서", title_auto: false, received_at: "2026-12-31T01:00:00Z" }],
      items: [daily("b", { doc_kind: "진단서", doc_sub: "" })],
    });
    await syncStaffKeywords(h.deps);
    assert.deepEqual(h.calls.patterns, [["진단서", "진단서"]]);
    assert.equal(h.faxes.get("b").title, "한옥자 진단서");
  });

  it("검색어와 담당자가 이미 찬 부천 자동 문서명은 다른 후보 때문에 ERP 를 부를 때 결과에 나오면 바꾼다", async () => {
    const h = harness({
      faxes: [
        { id: "b", client_id: BUCHEON, keyword: "한옥자", staff_name: "강제민", title: "노무제공내역서", title_auto: true, received_at: "2026-12-31T01:00:00Z" },
        { id: "o", client_id: "other", received_at: "2026-12-31T01:05:00Z" },
      ],
      items: [daily("b"), daily("o")],
    });
    await syncStaffKeywords(h.deps);
    assert.equal(h.calls.urls.length, 1);
    assert.equal(h.faxes.get("b").title, "한옥자 일용근로노무제공내역");
    assert.equal(h.faxes.get("b").keyword, "한옥자");
  });

  it("부천 문서명 대상만 있고 빈 칸이 없으면 ERP 를 새로 부르지 않는다", async () => {
    const h = harness({
      faxes: [{ id: "b", client_id: BUCHEON, keyword: "한옥자", staff_name: "강제민", title: "노무제공내역서", title_auto: true, received_at: "2026-12-31T01:00:00Z" }],
      items: [daily("b")],
    });
    const res = await syncStaffKeywords(h.deps);
    assert.equal(h.calls.urls.length, 0);
    assert.equal(res.skipped, "no_candidates");
    assert.equal(h.faxes.get("b").title, "노무제공내역서");
  });
});

describe("부천 문서명 규칙: ERP #339 추가 칸", () => {
  const empty = { decision: "", benefit: "", result: "", supplement_topic: "", additional_injury: false };
  const base = { match: "matched", victim_name: "홍길동", victim_branch: "부천지사", doc_branch: "부천지사" };
  const build = (extra) => buildBucheonFaxTitle({ ...base, ...extra }, BRANCH);
  const fresh = (extra) => build({ ...empty, ...extra });

  it("자격이력은 insurance 가 고용 또는 산재일 때만 쓴다", () => {
    assert.equal(fresh({ doc_kind: "고용보험 자격이력", doc_sub: "자격이력", insurance: "고용" }), "홍길동 고용보험");
    assert.equal(fresh({ doc_kind: "고용보험 자격이력", doc_sub: "자격이력", insurance: "산재" }), "홍길동 산재보험");
    assert.equal(fresh({ doc_kind: "고용보험 자격이력", doc_sub: "자격이력", insurance: "" }), "");
  });

  it("소견서는 additional_injury 의 true 와 false 를 구분한다", () => {
    assert.equal(fresh({ victim_name: "윤화영", doc_kind: "소견서", additional_injury: true }), "윤화영 추가상병소견서");
    assert.equal(fresh({ victim_name: "조형록", doc_kind: "소견서", additional_injury: false }), "조형록 소견서");
    assert.equal(build({ doc_kind: "소견서" }), "");
    for (const v of [null, ""]) assert.equal(build({ doc_kind: "소견서", additional_injury: v }), "");
    for (const v of ["true", "false", "1", 0]) assert.equal(build({ doc_kind: "소견서", additional_injury: v }), "");
    assert.equal(build({ doc_kind: "추가상병 소견서" }), "홍길동 추가상병소견서");
    assert.equal(build({ doc_kind: "추가상병 소견서", additional_injury: false }), "");
    assert.equal(fresh({ doc_kind: "진단서", additional_injury: true }), "홍길동 진단서");
  });

  it("결정통지서는 결정 대상을 쓰고 지급 결과를 문서명에 덧붙이지 않는다", () => {
    assert.equal(fresh({ victim_name: "홍철호", doc_kind: "결정통지서", decision: "휴업급여", benefit: "휴업급여", result: "지급" }), "홍철호 휴업급여 결정통지서");
    assert.equal(fresh({ victim_name: "홍철호", doc_kind: "결정통지서", decision: "장해일시금", result: "지급" }), "홍철호 장해일시금 결정통지서");
    assert.equal(fresh({ victim_name: "김홍광", doc_kind: "결정통지서", decision: "본인부담 치료비", result: "지급" }), "김홍광 본인부담치료비 결정통지서");
    assert.equal(fresh({ doc_kind: "결정통지서", decision: "부지급", benefit: "장해급여" }), "홍길동 장해급여 결정통지서");
    assert.equal(fresh({ doc_kind: "결정통지서", benefit: "요양급여", result: "지급" }), "홍길동 요양급여 결정통지서");
    assert.equal(fresh({ doc_kind: "결정통지서", decision: "휴업급여 부지급", result: "부지급" }), "홍길동 휴업급여 결정통지서");
  });

  it("처리결과알림은 benefit 을 쓴다", () => {
    assert.equal(fresh({ victim_name: "장현규", doc_kind: "처리결과알림", benefit: "장해급여", decision: "부지급" }), "장현규 장해급여 처리결과알림");
    assert.equal(fresh({ doc_kind: "장해급여 청구서 처리결과 알림", benefit: "장해급여", result: "지급" }), "홍길동 장해급여 처리결과알림");
    assert.equal(fresh({ doc_kind: "처리결과알림", decision: "장해급여" }), "홍길동 장해급여 처리결과알림");
    assert.equal(fresh({ doc_kind: "처리결과알림", decision: "부지급" }), "");
    assert.equal(fresh({ doc_kind: "처리결과알림", result: "지급" }), "");
  });

  it("결정 내용이 서로 다르거나 잘못 읽힌 값이면 쓰지 않는다", () => {
    assert.equal(fresh({ doc_kind: "결정통지서", decision: "(주)대우건설(건설일괄_산재)", result: "지급" }), "");
    assert.equal(fresh({ doc_kind: "결정통지서", decision: "(주)대우건설(건설일괄_산재)", benefit: "휴업급여" }), "");
    assert.equal(fresh({ doc_kind: "결정통지서", decision: "장해일시금", benefit: "휴업급여", result: "지급" }), "");
    assert.equal(fresh({ doc_kind: "결정통지서", decision: "부지급", benefit: "장해급여", result: "지급" }), "");
    assert.equal(fresh({ doc_kind: "결정통지서", decision: "부지급" }), "");
    assert.equal(fresh({ doc_kind: "결정통지서", result: "지급" }), "");
    assert.equal(fresh({ doc_kind: "처리결과알림", decision: "휴업급여", benefit: "장해급여" }), "");
    assert.equal(fresh({ doc_kind: "결정통지서", benefit: ["장해급여"] }), "");
  });

  it("보완요청은 supplement_topic 을 쓰고 다른 문서 종류를 임의로 바꾸지 않는다", () => {
    assert.equal(fresh({ victim_name: "김송학", doc_kind: "보완요청", supplement_topic: "소음성난청" }), "김송학 소음성난청 보완요청");
    assert.equal(fresh({ doc_kind: "보완요청", supplement_topic: "COPD" }), "홍길동 COPD 보완요청");
    assert.equal(fresh({ doc_kind: "보완요청", supplement_topic: "소음성난청, 근골격계" }), "");
    assert.equal(fresh({ doc_kind: "기타 안내문", supplement_topic: "소음성난청" }), "");
  });

  it("새 칸이 없거나 비어 있으면 기존 동작을 유지한다", () => {
    const blanks = { decision: null, benefit: "", result: "  ", supplement_topic: null };
    assert.equal(build({ ...blanks, doc_kind: "결정통지서" }), "");
    assert.equal(build({ ...blanks, doc_kind: "처리결과알림", doc_detail: "장해급여" }), "홍길동 장해급여 처리결과알림");
    assert.equal(build({ ...blanks, doc_kind: "보완요청", doc_detail: "소음성난청" }), "홍길동 소음성난청 보완요청");
    assert.equal(build({ ...blanks, doc_kind: "보완요청" }), "");
    assert.equal(build({ doc_kind: "결정통지서", decision: "휴업급여" }), "홍길동 휴업급여 결정통지서");
    assert.equal(build({ doc_kind: "결정통지서", decision: "기존결정" }), "홍길동 기존결정 결정통지서");
    assert.equal(build({ doc_kind: "소견서", doc_sub: "일반", additional_injury: null }), "홍길동 소견서");
  });

  it("다른 지사 재해자와 정리된 병원명을 그대로 쓴다", () => {
    const other = { victim_name: "김관재", victim_branch: "금천" };
    assert.equal(fresh({ ...other, doc_kind: "소견서", additional_injury: true }), "김관재(금천) 추가상병소견서");
    assert.equal(fresh({ ...other, doc_kind: "처리결과알림", benefit: "장해급여" }), "김관재(금천) 장해급여 처리결과알림");
    assert.equal(fresh({ ...other, doc_kind: "보완요청", supplement_topic: "난청" }), "김관재(금천) 난청 보완요청");
    assert.equal(fresh({ ...other, doc_sub: "자격이력", insurance: "산재" }), "김관재(금천) 산재보험");
    assert.equal(fresh({ doc_kind: "진찰요구서", exam_type: "난청특진", exam_hospital: "부천우리병원" }), "홍길동 난청특진 부천우리병원");
    assert.equal(build({ ...other, match: "unclassified", doc_kind: "소견서", additional_injury: true }), "");
  });

  it("기존 자동 문서명과 ERP 문서 종류가 다르면 확인된 종류만 쓴다", () => {
    const opt = { manualColumn: true };
    const item = { ...base, ...empty, doc_kind: "결정통지서", benefit: "장해급여", decision: "부지급" };
    assert.equal(bucheonTitlePatch({ title: "처리결과알림", title_auto: true }, item, BRANCH, opt).title, "홍길동 장해급여 처리결과알림");
    assert.equal(bucheonTitlePatch({ title: "결정통지서", title_auto: true }, { ...item, doc_kind: "처리결과알림" }, BRANCH, opt), null);
    assert.equal(bucheonTitlePatch({ title: "본인부담 치료비 통지서", title_auto: true }, item, BRANCH, opt), null);
    assert.equal(item.doc_kind, "결정통지서");
  });

  it("새 칸이 있어도 직원 문서명과 묶음 문서는 보호한다", () => {
    const opt = { manualColumn: true };
    const items = [
      { ...base, ...empty, doc_kind: "소견서", additional_injury: true },
      { ...base, ...empty, doc_kind: "결정통지서", benefit: "휴업급여" },
      { ...base, ...empty, doc_kind: "보완요청", supplement_topic: "소음성난청" },
      { ...base, ...empty, doc_sub: "자격이력", insurance: "산재" },
    ];
    for (const item of items) {
      assert.equal(bucheonTitlePatch({ title: "소견서", title_auto: true, title_manual: true }, item, BRANCH, opt), null);
      assert.equal(bucheonTitlePatch({ title: "", title_manual: true }, item, BRANCH, opt), null);
      assert.equal(bucheonTitlePatch({ title: "소견서", title_auto: false }, item, BRANCH, opt), null);
      assert.equal(bucheonTitlePatch({ title: "소견서", title_auto: true }, item, BRANCH, { manualColumn: false }), null);
      assert.equal(bucheonTitlePatch({ title: "직원이 쓴 문서명", title_auto: true }, item, BRANCH, opt), null);
      assert.equal(bucheonTitlePatch({ title: "소견서, 결정통지서", title_auto: true }, item, BRANCH, opt), null);
    }
  });

  it("동기화는 ERP 를 한 번만 부르고 부천 문서명만 기존 조건으로 저장하며 다른 지사는 유지한다", async () => {
    const opinion = daily("b", { ...empty, doc_kind: "소견서", doc_sub: "", additional_injury: true, title_suggestion: "ERP 제안" });
    const other = daily("o", { ...empty, doc_kind: "소견서", doc_sub: "", additional_injury: true, title_suggestion: "ERP 제안" });
    const race = daily("r", { ...empty, doc_kind: "보완요청", doc_sub: "", supplement_topic: "소음성난청" });
    const h = harness({
      faxes: [
        { id: "b", client_id: BUCHEON, received_at: "2026-12-31T01:00:00Z", title: "소견서", title_auto: true },
        { id: "o", client_id: "other", received_at: "2026-12-31T01:00:00Z" },
        { id: "r", client_id: BUCHEON, received_at: "2026-12-31T01:00:00Z", title: "자료보완요청", title_auto: true },
      ],
      items: [opinion, other, race],
      raceTitle: { r: "직원 수정" },
    });
    await syncStaffKeywords(h.deps);
    assert.equal(h.calls.urls.length, 1);
    assert.equal(h.faxes.get("b").title, "한옥자 추가상병소견서");
    assert.equal(h.faxes.get("r").title, "직원 수정");
    assert.equal(h.faxes.get("o").title, buildFaxTitle(other, "시흥지사", []));
    assert.deepEqual(h.calls.bucheonTitles.find((c) => c.id === "b").previous, "소견서");
  });
});

describe("부천 문서명 규칙: 보완요청 안전장치", () => {
  const base = { match: "matched", victim_name: "홍길동", victim_branch: "부천지사", doc_branch: "부천지사", doc_kind: "보완요청" };
  const build = (extra) => buildBucheonFaxTitle({ ...base, ...extra }, BRANCH);

  it("정해진 보완 주제만 문서명으로 만든다", () => {
    for (const topic of ["소음성난청", "난청", "COPD", "진폐", "근골격계", "뇌심혈관", "정신질환", "직업성암", "추가상병", "재요양"]) {
      assert.equal(build({ supplement_topic: topic }), `홍길동 ${topic} 보완요청`);
    }
    assert.equal(build({ supplement_topic: "소음성 난청" }), "홍길동 소음성난청 보완요청");
    assert.equal(build({ supplement_topic: "copd" }), "홍길동 COPD 보완요청");
  });

  it("주소나 진찰요청사항처럼 허용 목록에 없는 값은 쓰지 않는다", () => {
    for (const topic of ["주소", "진찰요청사항", "50", "33", "01", "소음성난청확인", "constructor", "__proto__"]) {
      assert.equal(build({ supplement_topic: topic }), "", topic);
      assert.equal(build({ supplement_topic: topic, doc_detail: "소음성난청" }), "", topic);
      assert.equal(build({ doc_detail: topic }), "", topic);
    }
    for (const [name, topic] of [["권희철", "주소"], ["정화", "진찰요청사항"]]) {
      const item = { ...base, victim_name: name, supplement_topic: topic };
      assert.equal(bucheonTitlePatch({ title: "" }, item, BRANCH, { manualColumn: true }), null);
      assert.equal(bucheonTitlePatch({ title: "진찰요구서", title_auto: true }, item, BRANCH, { manualColumn: true }), null);
    }
  });

  it("특진·진찰요구 정보가 있으면 보완요청 문서명을 만들지 않는다", () => {
    const exam = { exam_type: "난청특진", exam_hospital: "부천우리병원", disease: "난청" };
    for (const extra of [{ exam_type: exam.exam_type }, { exam_hospital: exam.exam_hospital }, exam]) {
      assert.equal(build({ ...extra, supplement_topic: "소음성난청" }), "");
      assert.equal(build({ ...extra, doc_detail: "소음성난청" }), "");
      assert.equal(build({ ...extra, doc_kind: "", doc_sub: "보완요청", supplement_topic: "난청" }), "");
    }
    assert.equal(build({ ...exam, doc_kind: "특별진찰요구서" }), "홍길동 난청특진 부천우리병원");
    assert.equal(build({ exam_type: "", exam_hospital: null, supplement_topic: "난청" }), "홍길동 난청 보완요청");
  });

  it("MPS 기존 문서명이 진찰요구서이면 허용된 주제라도 보완요청으로 바꾸지 않는다", () => {
    const item = { ...base, supplement_topic: "소음성난청" };
    for (const title of ["진찰요구서", "특별진찰요구서"]) {
      assert.equal(bucheonTitlePatch({ title, title_auto: true }, item, BRANCH, { manualColumn: true }), null);
    }
    assert.equal(bucheonTitlePatch({ title: "자료보완요청", title_auto: true }, item, BRANCH, { manualColumn: true }).title, "홍길동 소음성난청 보완요청");
  });
});
