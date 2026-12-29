import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  isComwelSender,
  parseRfc822,
  senderDomain,
} from "../supabase/functions/_shared/comwel-mail.js";

const SAMPLE = [
  "From: Comwel <notice@comwel.or.kr>",
  "Subject: =?UTF-8?B?6rO164uoIOyViOuCtA==?=",
  "Date: Wed, 30 Dec 2026 01:00:00 +0900",
  "MIME-Version: 1.0",
  "Content-Type: multipart/mixed; boundary=\"abc123\"",
  "",
  "--abc123",
  "Content-Type: text/plain; charset=utf-8",
  "",
  "공단 안내 본문입니다.",
  "--abc123",
  "Content-Type: application/x-hwp; name=\"notice.hwp\"",
  "Content-Disposition: attachment; filename=\"notice.hwp\"",
  "Content-Transfer-Encoding: base64",
  "",
  "SFdQREFUQQ==",
  "--abc123",
  "Content-Type: application/pdf; name=\"scan.pdf\"",
  "Content-Disposition: attachment; filename=\"scan.pdf\"",
  "Content-Transfer-Encoding: base64",
  "",
  "JVBERi0xLjQK",
  "--abc123--",
  "",
].join("\r\n");

describe("공단메일 분류", () => {
  it("comwel.or.kr 보낸사람만 공단메일로 본다", () => {
    assert.equal(isComwelSender("근로복지공단 <a@comwel.or.kr>"), true);
    assert.equal(isComwelSender("지사 <fax@justicelabor.co.kr>"), false);
    assert.equal(senderDomain("notice@mail.comwel.or.kr"), "mail.comwel.or.kr");
    assert.equal(isComwelSender("notice@mail.comwel.or.kr"), true);
  });

  it("제목·본문·첨부 전부를 읽는다", () => {
    const parsed = parseRfc822(SAMPLE);
    assert.equal(parsed.comwel, true);
    assert.equal(parsed.fromEmail, "notice@comwel.or.kr");
    assert.equal(parsed.subject, "공단 안내");
    assert.match(parsed.bodyText, /공단 안내 본문/);
    assert.equal(parsed.attachments.length, 2);
    assert.equal(parsed.attachments[0].filename, "notice.hwp");
    assert.equal(parsed.attachments[1].filename, "scan.pdf");
    assert.equal(new TextDecoder().decode(parsed.attachments[0].bytes), "HWPDATA");
  });
});
