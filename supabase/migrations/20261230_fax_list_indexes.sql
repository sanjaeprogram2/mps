-- 팩스 수신함 목록. 휴지통은 folder = 'trash' 로 구분한다.
-- 목록 조회는 file_data 를 읽지 않는다.

create index if not exists faxes_client_received_idx
  on public.faxes (client_id, received_at desc);

create index if not exists faxes_kind_received_idx
  on public.faxes (kind, received_at desc);

create index if not exists faxes_folder_received_idx
  on public.faxes (folder, received_at desc);

create index if not exists faxes_client_folder_received_idx
  on public.faxes (client_id, folder, received_at desc);

create index if not exists faxes_unread_folder_idx
  on public.faxes (folder, received_at desc)
  where is_read = false;
