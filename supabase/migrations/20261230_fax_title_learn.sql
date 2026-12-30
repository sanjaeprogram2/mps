-- 새 팩스 문서명 자동 채우기와 직원 표기 학습.
-- 기존 title 값은 바꾸지 않는다.

alter table public.faxes
  add column if not exists title_auto boolean not null default false;

alter table public.faxes
  add column if not exists title_learned boolean not null default false;

create table if not exists public.title_patterns (
  doc_kind text not null,
  suffix text not null,
  count integer not null default 0,
  primary key (doc_kind, suffix)
);

alter table public.title_patterns enable row level security;
