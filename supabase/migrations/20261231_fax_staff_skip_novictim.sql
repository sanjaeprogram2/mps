-- sync-fax-staff: 재해자가 없는 문서를 반복 확인에서 빼고, 조회 시작점(since)을 ERP next_since 로 전진시킨다.
-- 기존 faxes.keyword / title 값은 바꾸지 않는다.

-- ERP 가 마지막으로 답한 내용. 반복 확인에서 뺄지 판단할 때만 쓴다.
alter table public.fax_staff_checks
  add column if not exists erp_match text;

alter table public.fax_staff_checks
  add column if not exists erp_doc_kind text;

alter table public.fax_staff_checks
  add column if not exists erp_staff_empty boolean;

alter table public.fax_staff_checks
  add column if not exists erp_answered_at timestamptz;

-- 뒤로 돌아가 보는 재확인을 마지막으로 한 시각. 1시간에 한 번보다 자주 하지 않는다.
alter table public.fax_staff_sync
  add column if not exists last_recheck_at timestamptz;
