-- 근로복지공단 메일 저장. 기존 팩스 테이블 칸은 유지하고 필요한 칸만 더한다.
-- 메일함 POP3 수신 함수(fetch-fax-mail)는 변경하지 않는다.

alter table public.faxes add column if not exists mail_from text;
alter table public.faxes add column if not exists mail_subject text;
alter table public.faxes add column if not exists mail_body text;
alter table public.faxes add column if not exists mail_uidl text;

do $$
declare
  fax_id_type text;
begin
  select format_type(a.atttypid, a.atttypmod) into fax_id_type
  from pg_attribute a
  join pg_class c on c.oid = a.attrelid
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relname = 'faxes' and a.attname = 'id'
    and a.attnum > 0 and not a.attisdropped;

  execute format($f$
    create table if not exists public.fax_attachments (
      id uuid primary key default gen_random_uuid(),
      fax_id %s not null references public.faxes(id) on delete cascade,
      file_name text not null,
      file_path text not null,
      content_type text,
      size_bytes integer,
      created_at timestamptz not null default now()
    )
  $f$, fax_id_type);
end $$;

create index if not exists fax_attachments_fax_idx on public.fax_attachments (fax_id);

create table if not exists public.comwel_mail_seen (
  account_id text not null,
  uidl text not null,
  seen_at timestamptz not null default now(),
  primary key (account_id, uidl)
);

alter table public.fax_attachments enable row level security;
alter table public.comwel_mail_seen enable row level security;

drop policy if exists fax_attachments_admin on public.fax_attachments;
create policy fax_attachments_admin on public.fax_attachments
  for select using (
    exists (
      select 1 from public.faxes f
      where f.id = fax_attachments.fax_id
    )
  );

-- 공단메일 첨부 목록. 기존 지사 권한은 faxes RLS를 따른다.
create or replace function public.fax_attachments_list(p_fax_id text)
returns setof public.fax_attachments
language sql
stable
security invoker
set search_path = public
as $$
  select a.*
  from public.fax_attachments a
  join public.faxes f on f.id = a.fax_id
  where f.id::text = p_fax_id
$$;

grant execute on function public.fax_attachments_list(text) to authenticated;
