-- 부천지사 팩스 수신함의 담당자 칸.
-- 기존 faxes.keyword / title 값은 바꾸지 않는다.
-- 다른 지사는 staff_name 을 쓰지 않는다.

alter table public.faxes
  add column if not exists staff_name text;

alter table public.faxes
  add column if not exists staff_name_manual boolean not null default false;

alter table public.faxes
  add column if not exists keyword_manual boolean not null default false;

comment on column public.faxes.staff_name is '부천지사 담당자 칸. ERP 담당자 이름. 다른 지사는 쓰지 않는다.';
comment on column public.faxes.staff_name_manual is '직원이 담당자 칸을 저장했으면 true. 비워 둔 경우에도 true 라서 자동 채우기가 다시 넣지 않는다.';
comment on column public.faxes.keyword_manual is '직원이 검색어를 저장했으면 true. 부천지사 자동 채우기는 이 값이 true 이면 검색어를 바꾸지 않는다.';

-- 직원이 검색어를 고치면 수동으로 표시한다. 자동 채우기는 service role 이라 auth.uid() 가 없다.
create or replace function public.faxes_mark_keyword_manual()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if auth.uid() is not null and new.keyword is distinct from old.keyword then
    new.keyword_manual := true;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_faxes_keyword_manual on public.faxes;
create trigger trg_faxes_keyword_manual
  before update of keyword on public.faxes
  for each row execute procedure public.faxes_mark_keyword_manual();

-- 담당자 칸 저장. 권한 검사는 fax_update 와 같다.
-- 부천지사 팩스만 저장한다. 빈 값으로 저장해도 직원이 정한 값으로 본다.
create or replace function public.fax_staff_update(p_id uuid, p_staff_name text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not exists (
    select 1 from public.faxes f
    where f.id = p_id
      and (f.client_id in (select public.my_client_ids()) or public.is_admin())
  ) then
    raise exception '권한이 없어요';
  end if;

  if not exists (
    select 1
    from public.faxes f
    join public.clients c on c.id = f.client_id
    where f.id = p_id
      and c.name = '공정노무법인 부천지사'
  ) then
    raise exception '부천지사 팩스만 담당자를 저장할 수 있어요';
  end if;

  update public.faxes
  set staff_name = nullif(btrim(coalesce(p_staff_name, '')), ''),
      staff_name_manual = true
  where id = p_id;
end;
$$;

revoke all on function public.fax_staff_update(uuid, text) from public;
grant execute on function public.fax_staff_update(uuid, text) to authenticated, service_role;
