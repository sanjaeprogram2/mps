-- faxes.kind 에 공단메일(comwel)을 허용한다.
-- 기존 fax, email 값은 그대로 두고, 여러 번 실행해도 안전하다.

do $$
declare
  def text;
begin
  select pg_get_constraintdef(c.oid) into def
  from pg_constraint c
  join pg_class t on t.oid = c.conrelid
  join pg_namespace n on n.oid = t.relnamespace
  where n.nspname = 'public'
    and t.relname = 'faxes'
    and c.conname = 'faxes_kind_chk';

  if def is null then
    alter table public.faxes
      add constraint faxes_kind_chk
      check (kind in ('fax', 'email', 'comwel'));
  elsif position('comwel' in def) = 0 then
    alter table public.faxes drop constraint faxes_kind_chk;
    alter table public.faxes
      add constraint faxes_kind_chk
      check (kind in ('fax', 'email', 'comwel'));
  end if;
end $$;
