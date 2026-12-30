-- sync-fax-staff 안전장치: 겹침 방지 잠금, ERP 조회 한도 설정, 처음 조회 시각, 공휴일 표.
-- 기존 faxes.keyword / title 값은 바꾸지 않는다.
-- 이 파일은 PR 에만 있고 아직 운영 DB 에 적용하지 않았다.

alter table public.fax_staff_sync
  add column if not exists running_since timestamptz;

-- ERP 가 since 를 받아 주는 최대 과거 기간(일). erp #329 는 2일.
-- 소스가 ERP 한도를 7일로 늘려 배포한 뒤 7 로 바꾼다.
alter table public.fax_staff_sync
  add column if not exists erp_lookback_days integer not null default 2;

-- 팩스를 처음 ERP 에 조회한 시각. 여기서 24시간이 지나도 결과가 없으면 대상에서 뺀다.
create table if not exists public.fax_staff_checks (
  fax_id uuid primary key references public.faxes(id) on delete cascade,
  first_checked_at timestamptz not null default now()
);

alter table public.fax_staff_checks enable row level security;

-- 한국 공휴일(대체공휴일 포함). 함수는 KST 오늘이 이 표에 있고 confirmed 이면 아무것도 하지 않는다.
-- 임시공휴일이나 새로 정해지는 대체공휴일은 여기에 한 줄 넣으면 된다.
create table if not exists public.mps_holidays (
  day date primary key,
  name text not null,
  confirmed boolean not null default true
);

alter table public.mps_holidays enable row level security;

-- 출처: 우주항공청 「2027년 월력요항」(2026-06-29 발표, 관보 게재)의 공휴일 표.
--   정리본 대조: https://lifebase.kr/blog/20124-2027-calendar-holidays-guide/
-- 2026년은 12월 30일 기준 남은 공휴일이 없다(마지막 공휴일은 12월 25일 기독탄신일).
-- 2026-12-30 현재 확정되지 않은 임시공휴일·대체공휴일은 넣지 않았다. 정해지면 confirmed 와 함께 추가한다.
insert into public.mps_holidays (day, name, confirmed) values
  ('2027-01-01', '1월 1일', true),
  ('2027-02-06', '설날 연휴', true),
  ('2027-02-07', '설날', true),
  ('2027-02-08', '설날 연휴', true),
  ('2027-02-09', '설날 대체공휴일', true),
  ('2027-03-01', '삼일절', true),
  ('2027-05-01', '노동절', true),
  ('2027-05-03', '노동절 대체공휴일', true),
  ('2027-05-05', '어린이날', true),
  ('2027-05-13', '부처님 오신 날', true),
  ('2027-06-06', '현충일', true),
  ('2027-07-17', '제헌절', true),
  ('2027-07-19', '제헌절 대체공휴일', true),
  ('2027-08-15', '광복절', true),
  ('2027-08-16', '광복절 대체공휴일', true),
  ('2027-09-14', '추석 연휴', true),
  ('2027-09-15', '추석', true),
  ('2027-09-16', '추석 연휴', true),
  ('2027-10-03', '개천절', true),
  ('2027-10-04', '개천절 대체공휴일', true),
  ('2027-10-09', '한글날', true),
  ('2027-10-11', '한글날 대체공휴일', true),
  ('2027-12-25', '기독탄신일', true),
  ('2027-12-27', '기독탄신일 대체공휴일', true)
on conflict (day) do nothing;
