-- MPS 팩스 PDF → 공정ERP 전송 설정·대기열.
-- 메일함(POP3) 읽기 함수와 테이블은 변경하지 않는다.
-- 기존 팩스 행은 INSERT 트리거가 없으므로 자동 전송되지 않는다.

create or replace function public.mps_col_type(p_table text, p_column text)
returns text
language sql
stable
as $$
  select format_type(a.atttypid, a.atttypmod)
  from pg_attribute a
  join pg_class c on c.oid = a.attrelid
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public'
    and c.relname = p_table
    and a.attname = p_column
    and a.attnum > 0
    and not a.attisdropped
$$;

do $$
declare
  fax_id_type text := public.mps_col_type('faxes', 'id');
  client_id_type text := public.mps_col_type('clients', 'id');
begin
  if fax_id_type is null or client_id_type is null then
    raise exception 'faxes.id 또는 clients.id 를 찾을 수 없습니다';
  end if;

  execute format($f$
    create table if not exists public.erp_forward_settings (
      client_id %s primary key references public.clients(id) on delete cascade,
      enabled boolean not null default false,
      enabled_at timestamptz,
      updated_at timestamptz not null default now()
    )
  $f$, client_id_type);

  execute format($f$
    create table if not exists public.erp_forward_queue (
      fax_id %s primary key references public.faxes(id) on delete cascade,
      client_id %s references public.clients(id) on delete set null,
      status text not null default 'pending',
      attempts integer not null default 0,
      next_retry_at timestamptz not null default now(),
      last_error text,
      sent_at timestamptz,
      created_at timestamptz not null default now(),
      constraint erp_forward_queue_status_chk check (status in ('pending','sent','skipped','failed'))
    )
  $f$, fax_id_type, client_id_type);
end $$;

create index if not exists erp_forward_queue_due_idx
  on public.erp_forward_queue (status, next_retry_at);

alter table public.erp_forward_settings enable row level security;
alter table public.erp_forward_queue enable row level security;

create or replace function public.is_mps_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and role = 'admin'
  );
$$;

drop policy if exists erp_forward_settings_admin on public.erp_forward_settings;
create policy erp_forward_settings_admin on public.erp_forward_settings
  for all using (public.is_mps_admin()) with check (public.is_mps_admin());

drop policy if exists erp_forward_queue_admin on public.erp_forward_queue;
create policy erp_forward_queue_admin on public.erp_forward_queue
  for select using (public.is_mps_admin());

create or replace function public.erp_forward_settings_list()
returns setof public.erp_forward_settings
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_mps_admin() then
    raise exception '권한이 없어요';
  end if;
  return query
    select s.* from public.erp_forward_settings s
    order by s.client_id;
end;
$$;

create or replace function public.erp_forward_set(p_client_id text, p_enabled boolean)
returns public.erp_forward_settings
language plpgsql
security definer
set search_path = public
as $$
declare
  rec public.erp_forward_settings;
  cid public.erp_forward_settings.client_id%type;
begin
  if not public.is_mps_admin() then
    raise exception '권한이 없어요';
  end if;
  cid := p_client_id::text::public.erp_forward_settings.client_id%type;
  insert into public.erp_forward_settings(client_id, enabled, enabled_at, updated_at)
  values (
    cid,
    coalesce(p_enabled, false),
    case when coalesce(p_enabled, false) then now() else null end,
    now()
  )
  on conflict (client_id) do update
    set enabled = excluded.enabled,
        enabled_at = case
          when excluded.enabled then coalesce(public.erp_forward_settings.enabled_at, now())
          else public.erp_forward_settings.enabled_at
        end,
        updated_at = now()
  returning * into rec;
  -- 끌 때는 enabled 만 내리고 enabled_at 은 유지한다. 다시 켜도 그 이전 문서는 보내지 않는다.
  if not rec.enabled then
    update public.erp_forward_settings
      set enabled = false, updated_at = now()
      where client_id = rec.client_id
      returning * into rec;
  end if;
  return rec;
end;
$$;

create or replace function public.erp_forward_enqueue_fax()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  st public.erp_forward_settings;
  recv timestamptz;
begin
  if new.client_id is null then
    return new;
  end if;
  select * into st from public.erp_forward_settings where client_id = new.client_id;
  if st is null or not st.enabled or st.enabled_at is null then
    return new;
  end if;
  recv := coalesce(new.received_at, now());
  if recv < st.enabled_at then
    return new;
  end if;
  insert into public.erp_forward_queue(fax_id, client_id, status, attempts, next_retry_at)
  values (new.id, new.client_id, 'pending', 0, now())
  on conflict (fax_id) do nothing;
  return new;
end;
$$;

drop trigger if exists trg_erp_forward_enqueue on public.faxes;
create trigger trg_erp_forward_enqueue
  after insert or update of client_id on public.faxes
  for each row execute procedure public.erp_forward_enqueue_fax();

-- 이후 일괄 전송용. 기본 배포에서는 호출하지 않는다.
create or replace function public.erp_forward_enqueue_historical(p_client_id text, p_force boolean default false)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  n integer := 0;
begin
  if not public.is_mps_admin() then
    raise exception '권한이 없어요';
  end if;
  if not coalesce(p_force, false) then
    return 0;
  end if;
  insert into public.erp_forward_queue(fax_id, client_id, status, attempts, next_retry_at)
  select f.id, f.client_id, 'pending', 0, now()
  from public.faxes f
  where f.client_id::text = p_client_id
  on conflict (fax_id) do nothing;
  get diagnostics n = row_count;
  return n;
end;
$$;

grant execute on function public.erp_forward_settings_list() to authenticated;
grant execute on function public.erp_forward_set(text, boolean) to authenticated;
grant execute on function public.is_mps_admin() to authenticated;
