-- sync-fax-staff: ERP 가 재해자를 잇지 못한 팩스를 직원이 쓴 문서명의 이름으로 한 번만 조회하도록 기록한다.
-- 기존 faxes 값은 바꾸지 않는다.

alter table public.fax_staff_checks
  add column if not exists title_name_lookup_at timestamptz;

comment on column public.fax_staff_checks.title_name_lookup_at is '문서명 이름으로 ERP 재해자를 조회한 시각. 값이 있으면 다시 조회하지 않는다.';

-- 이름 조회 창구가 아직 없을 때(404) 다시 확인하기 전까지 쉬는 시각.
alter table public.fax_staff_sync
  add column if not exists title_name_lookup_missing_until timestamptz;
