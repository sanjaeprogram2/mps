-- 새 팩스의 검색어에 ERP 담당자 이름을 넣기 위한 칸과 체크포인트.
-- 기존 keyword 값은 바꾸지 않는다. 체크포인트는 이 SQL을 적용한 시각이다.

alter table public.faxes
  add column if not exists keyword_prev text;

create table if not exists public.fax_staff_sync (
  id text primary key,
  since timestamptz not null,
  cutoff timestamptz not null,
  updated_at timestamptz not null default now()
);

alter table public.fax_staff_sync
  add column if not exists cutoff timestamptz;

insert into public.fax_staff_sync (id, since, cutoff)
values ('default', now(), now())
on conflict (id) do nothing;

alter table public.fax_staff_sync enable row level security;
