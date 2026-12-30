# MPS 관리센터

https://www.justicecompany.co.kr/ 에서 동작하는 한 페이지 앱입니다. 화면은 `index.html`이고, 데이터와 메일 수신은 Supabase를 씁니다.

메일함은 지금처럼 POP3S(`pop3s.hiworks.com`)로 읽습니다. 공정ERP가 같은 메일함을 따로 읽지 않습니다.

## 새 팩스·스캔 PDF를 공정ERP로 보내기

지사별로 **기본값은 꺼짐**입니다. 켠 뒤에 들어온 PDF만 보냅니다. 이미 쌓인 문서는 보내지 않습니다. 나중에 일괄 전송이 필요하면 `erp_forward_enqueue_historical(..., true)`를 쓰면 됩니다.

전송은 서버(Edge Function `forward-fax-erp`)에서만 합니다. 서명 비밀값은 브라우저에 두지 않습니다.

### 보내는 형식

공정ERP [PR #317](https://github.com/sanjaeprogram2/erp/pull/317) 수신 형식과 같습니다.

`POST <ERP_INTAKE_URL>`  
기본값: `https://gjsupport.xyz/api/intake/v1/fax`  
`Content-Type: application/json`  
헤더: `X-MPS-Signature: t=<unix초>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">`

팩스·스캔 JSON:

| 필드 | 내용 |
|---|---|
| `mps_doc_id` | MPS 문서 id |
| `kind` | `fax` 또는 `scan` |
| `branch` | 지사 이름 |
| `fax_from` | 보낸 팩스번호 |
| `received_at` | 수신 시각 |
| `filename` | PDF 파일 이름 |
| `pdf_base64` | PDF base64 |

공단메일 JSON:

| 필드 | 내용 |
|---|---|
| `mps_doc_id` | MPS 문서 id |
| `kind` | `공단메일` |
| `branch` | 지사 이름 |
| `received_at` | 수신 시각 |
| `mail_from` | 보낸사람 |
| `mail_subject` | 메일 제목 |
| `mail_body` | 메일 본문 텍스트 |
| `attachments` | 배열. 각 항목은 `filename`, `content_type`, `content_base64` |

같은 `mps_doc_id`는 다시 보내지 않습니다. 실패하면 대기열에서 재시도합니다. 로그에는 문서 id와 상태만 남기고 팩스번호·메일 본문·PDF 내용은 남기지 않습니다.

### 환경변수 (Supabase Edge Function)

- `ERP_INTAKE_URL` — ERP 수신 주소. 호스트만 넣으면 `/api/intake/v1/fax`를 붙입니다.
- `ERP_INTAKE_SECRET` — HMAC 비밀값. ERP `FAX_INTAKE_SECRET`과 같아야 합니다.
- `ERP_FORWARD_CRON_SECRET` — 선택. 스케줄 호출용.
- `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_ANON_KEY` — 함수 기본값.

### 배포 순서

1. 공정ERP에 수신 창구(`/api/intake/v1/fax`)와 `ERP_INTAKE_SECRET`을 먼저 반영합니다.
2. MPS Supabase에 `supabase/migrations/20261230_erp_forward.sql`, `supabase/migrations/20261230_comwel_mail.sql`, `supabase/migrations/20261230_comwel_kind.sql`을 적용합니다.
3. Edge Function `forward-fax-erp`와 `capture-comwel-mail`을 배포하고 위 환경변수를 넣습니다. 기존 `fetch-fax-mail`은 그대로 둡니다.
4. 1분마다 `capture-comwel-mail` → `fetch-fax-mail` → `forward-fax-erp` 순으로 호출합니다. 화면의 「지금 확인」도 같은 순서입니다.
5. MPS 화면 거래처에서 해당 지사의 **공정ERP 전송**을 켭니다.

기존 수신함, 보관함, 메일 발송, 팩스 메일(POP3) 설정은 그대로입니다.

## 복합기 스캔 → 이메일 (Samsung SL-X6250LX)

스캔 문서를 그 지사 팩스 메일로 보내면, 팩스와 같은 경로로 MPS에 들어옵니다. 메일함 읽는 방식은 바꾸지 않습니다.

대상 메일(지사 팩스 메일):

- 금정 `geumjeong@justicelabor.co.kr`
- 금천 `geumcheon@justicelabor.co.kr`
- 남구로 `namguro@justicelabor.co.kr`
- 부천 `bucheon@justicelabor.co.kr`
- 수원 `suwon@justicelabor.co.kr`
- 시흥 `siheung@justicelabor.co.kr`
- 안산 `ansan@justicelabor.co.kr`
- 하남 `hanam@justicelabor.co.kr`

설정 방법:

1. 복합기와 같은 네트워크 PC에서 브라우저로 복합기 주소에 접속합니다.  
   시흥 `192.168.0.200`, 금천 `.201`, 금정 `.202`, 수원 `.203`, 남구로 `172.30.1.204`, 부천 `.205`, 안산 `.206`, 하남 `.207`
2. SyncThru Web Service에 관리자로 로그인합니다.
3. **설정 → 네트워크 설정 → 송신 메일 서버(SMTP)** 에 하이웍스 SMTP를 넣습니다.  
   서버 `smtp.hiworks.com`, 포트 465(SSL) 또는 587(TLS), 인증은 그 지사 팩스 메일 계정.
4. **주소록**에 그 지사 팩스 메일 주소를 넣습니다.
5. **스캔 → 이메일** 또는 **Send to Email**에서 받는 사람을 그 지사 팩스 메일로 지정합니다.
6. 파일 형식은 **PDF**로 합니다.
7. 시험으로 한 장 스캔해 MPS 팩스 화면 받은 문서에 PDF가 쌓이는지 확인합니다.

「보낸사람만 읽기」가 비어 있으면 안 읽은 메일을 모두 가져옵니다. 스캔 메일도 같은 메일함으로 오면 됩니다.

## 근로복지공단 메일

지사 팩스 메일함에 들어온 메일 가운데 보낸사람 주소 끝이 `comwel.or.kr`이면 수신함에 **공단메일**로 표시합니다. 제목, 본문, HWP·HWPX·DOCX 등 첨부를 모두 저장합니다. 팩스 처리는 그대로입니다.

직원 개인 메일함으로 오는 공단 메일은 하이웍스 자동전달로 그 지사 팩스 메일함에 사본을 보냅니다.

1. 하이웍스에 직원 개인 메일로 로그인합니다.
2. **메일 → 환경설정 → 자동 전달** 또는 **메일 전달**을 엽니다.
3. 전달 받을 주소에 그 지사 팩스 메일 주소를 넣습니다.  
   예: 시흥 `siheung@justicelabor.co.kr`
4. **원본을 받은편지함에 남김**을 켭니다. 개인 메일함의 원본은 그대로 두고 사본만 지사 메일함으로 갑니다.
5. 조건이 있으면 보낸사람 도메인을 `comwel.or.kr`로 합니다.
6. 저장한 뒤 공단 메일 한 통을 받아, 개인 메일함과 MPS 수신함의 공단메일에 같이 보이는지 확인합니다.

자동전달은 메일함 사본만 만듭니다. MPS의 POP3 수신 방식은 바꾸지 않습니다.

### 매분 공단메일 확인

기존 팩스 가져오기 작업과 ERP 전송 작업(`jobid` 4)은 그대로 둡니다. 아래만 추가합니다. `<ERP_FORWARD_CRON_SECRET>`은 Edge Function에 넣은 값과 같아야 합니다.

```sql
select cron.schedule(
  'mps-capture-comwel-mail',
  '* * * * *',
  $cron$
  select net.http_post(
    url := 'https://rixdncndqihpmausfwwq.supabase.co/functions/v1/capture-comwel-mail',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer <SUPABASE_SERVICE_ROLE_KEY>',
      'x-erp-forward-cron', '<ERP_FORWARD_CRON_SECRET>'
    ),
    body := '{}'::jsonb
  );
  $cron$
);
```

화면의 「지금 확인」은 로그인한 사용자로 계속 호출합니다.

한 번 호출할 때는 모든 메일함의 아직 보지 않은 메일 가운데 가장 최근 것부터 봅니다. 헤더만 읽고, `comwel.or.kr`이 아니면 본문을 받지 않습니다. 새 공단메일은 1~2분 안에 잡히게 합니다. 시간이 남을 때만 오래된 미확인 메일을 조금씩 이어서 봅니다. 공단메일 본문은 한 번에 최대 2통, 전체 약 12초 안에 멈춥니다. 공단메일은 저장이 끝난 뒤에만 봤음으로 남깁니다.

## 팩스 수신함

수신함은 한 번에 50건만 불러옵니다. 이전·다음·마지막·더 보기로 가장 오래된 문서까지 볼 수 있습니다. 받은 문서·보관함·휴지통 건수와 안 읽은 건수는 전체 행을 기준으로 셉니다. 문서명·검색어·발신번호 검색과 기간 검색도 전체 행에 적용됩니다. 목록에는 `file_data`를 넣지 않고, 보기·저장할 때만 파일을 가져옵니다.

인덱스는 `supabase/migrations/20261230_fax_list_indexes.sql` 입니다. 화면을 올린 뒤 이 SQL을 적용해야 목록 조회가 인덱스를 탑니다.

## 새 팩스 검색어에 담당자 이름

ERP 매칭 결과를 근무일 09~19시(KST)에 2분마다 읽어, 배포 이후 들어온 팩스 가운데 검색어가 비어 있는 것만 담당자 이름으로 채웁니다. 이미 적힌 검색어와 예전 팩스는 바꾸지 않습니다. ERP 창구가 없거나 실패하면 이번만 건너뛰고, 팩스 수집과 ERP 전송은 그대로 둡니다.

함수 이름: `sync-fax-staff`

환경변수는 기존과 같습니다. `ERP_INTAKE_URL`, `ERP_INTAKE_SECRET`, `ERP_FORWARD_CRON_SECRET`.

문서명이 비어 있는 새 팩스는 같은 주기 작업이 채웁니다. 자격이력·일용근로·특진요구서는 ERP `title_suggestion`을 그대로 쓰고, 그 밖의 종류는 직원이 직접 적은 문서명에서 배운 표기를 씁니다. 직원이 적은 문서명은 덮어쓰지 않습니다. `supabase/migrations/20261230_fax_title_learn.sql`도 함께 적용합니다.

먼저 `supabase/migrations/20261230_fax_staff_keyword.sql`을 적용한 뒤 함수를 배포합니다. 스케줄 예:

```sql
select cron.schedule(
  'mps-sync-fax-staff',
  '*/2 0-9 * * 1-5',
  $cron$
  select net.http_post(
    url := 'https://rixdncndqihpmausfwwq.supabase.co/functions/v1/sync-fax-staff',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer <SUPABASE_SERVICE_ROLE_KEY>',
      'x-erp-forward-cron', '<ERP_FORWARD_CRON_SECRET>'
    ),
    body := '{}'::jsonb
  );
  $cron$
);
```

## 시험

```bash
npm test
```
