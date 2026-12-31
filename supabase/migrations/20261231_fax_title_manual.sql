-- 직원이 문서명을 고쳤는지 표시한다.
-- 운영 fax_update(p_id, p_title, p_keyword, p_folder) 는 title 만 바꾸고 title_auto 는 바꾸지 않는다.
-- 그래서 title_auto 만으로는 자동으로 붙은 문서명과 직원이 고친 문서명을 가를 수 없다.
-- 기존 faxes.title 값은 바꾸지 않는다.

alter table public.faxes
  add column if not exists title_manual boolean not null default false;

comment on column public.faxes.title_manual is '직원이 문서명을 저장했으면 true. 부천지사 문서명 규칙은 이 값이 true 이면 문서명을 바꾸지 않는다.';

-- 직원이 문서명을 고치면 수동으로 표시한다. 자동 채우기는 service role 이라 auth.uid() 가 없다.
-- 직원이 문서명을 비워 저장한 경우에도 수동으로 본다.
create or replace function public.faxes_mark_title_manual()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if auth.uid() is not null and new.title is distinct from old.title then
    new.title_manual := true;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_faxes_title_manual on public.faxes;
create trigger trg_faxes_title_manual
  before update of title on public.faxes
  for each row execute procedure public.faxes_mark_title_manual();
