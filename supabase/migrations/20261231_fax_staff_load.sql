-- sync-fax-staff 의 ERP 호출 줄이기.
-- 기존 faxes.keyword / title 값은 바꾸지 않는다.

-- 마지막으로 ERP 에 확인한 시각. 결과가 없던 팩스는 이 시각에서 15분이 지나야 다시 확인한다.
alter table public.fax_staff_checks
  add column if not exists last_checked_at timestamptz;

-- 이미 확인한 팩스는 처음 조회 시각을 마지막 확인 시각으로 본다.
update public.fax_staff_checks
   set last_checked_at = first_checked_at
 where last_checked_at is null;

-- ERP 타임아웃·오류 뒤 이 시각까지 ERP 를 부르지 않는다.
alter table public.fax_staff_sync
  add column if not exists backoff_until timestamptz;

-- 결과 쪽이 꽉 차서 멈춘 실행의 다음 쪽 위치와 그때의 확인 종류(new / recheck).
alter table public.fax_staff_sync
  add column if not exists scan_cursor timestamptz;

alter table public.fax_staff_sync
  add column if not exists scan_mode text;
