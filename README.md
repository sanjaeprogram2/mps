# MPS 관리센터

https://www.justicecompany.co.kr/ 에서 동작하는 한 페이지 앱입니다. 화면은 `index.html`이고, 데이터와 메일 수신은 Supabase를 씁니다.

메일함은 지금처럼 POP3S(`pop3s.hiworks.com`)로 읽습니다. 공정ERP가 같은 메일함을 따로 읽지 않습니다.

## 새 팩스·스캔 PDF를 공정ERP로 보내기

지사별로 **기본값은 꺼짐**입니다. 켠 뒤에 들어온 PDF만 보냅니다. 이미 쌓인 문서는 보내지 않습니다. 나중에 일괄 전송이 필요하면 `erp_forward_enqueue_historical(..., true)`를 쓰면 됩니다.

전송은 서버(Edge Function `forward-fax-erp`)에서만 합니다. 서명 비밀값은 브라우저에 두지 않습니다.

### 보내는 형식

`POST <ERP_INTAKE_URL>`  
기본값: `https://gjsupport.xyz/api/intake/v1/fax`  
`Content-Type: multipart/form-data`  
헤더: `X-MPS-Signature: t=<unix초>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">`

필드 이름:

| 필드 | 내용 |
|---|---|
| `file` | PDF 파일 |
| `branch` | 지사 이름 |
| `from_number` | 보낸 팩스번호 |
| `received_at` | 수신 시각 |
| `mps_document_id` | MPS 문서 id |
| `kind` | `fax` / `scan` / `email` |

같은 `mps_document_id`는 다시 보내지 않습니다. 실패하면 대기열에서 재시도합니다. 로그에는 문서 id와 상태만 남기고 팩스번호·PDF 내용은 남기지 않습니다.

### 환경변수 (Supabase Edge Function)

- `ERP_INTAKE_URL` — ERP 수신 주소. 호스트만 넣으면 `/api/intake/v1/fax`를 붙입니다.
- `ERP_INTAKE_SECRET` — HMAC 비밀값. ERP와 같아야 합니다.
- `ERP_FORWARD_CRON_SECRET` — 선택. 스케줄 호출용.
- `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_ANON_KEY` — 함수 기본값.

### 배포 순서

1. 공정ERP에 수신 창구(`/api/intake/v1/fax`)와 `ERP_INTAKE_SECRET`을 먼저 반영합니다.
2. MPS Supabase에 `supabase/migrations/20261230_erp_forward.sql`을 적용합니다.
3. Edge Function `forward-fax-erp`를 배포하고 위 환경변수를 넣습니다.
4. 1분마다 함수를 호출하도록 스케줄을 겁니다. 화면의 「지금 확인」 뒤에도 한 번 호출합니다.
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

## 시험

```bash
npm test
```
