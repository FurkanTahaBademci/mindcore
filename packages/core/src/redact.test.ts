/**
 * Gizli bilgi maskeleme ölçümü: 35 gizli biçim + 2 yanlış pozitif örneği.
 * Tüm değerler sentetiktir (deterministik üreteç); gerçek anahtar içermez.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { redactDeep, redactSecrets } from "./redact.ts";

const ALNUM = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const fake = (n: number, alphabet = ALNUM) =>
  Array.from({ length: n }, (_, i) => alphabet[(i * 7 + 3) % alphabet.length]).join("");

/** [ad, metin, metinde kalmaması gereken parça] */
const SECRETS: Array<[string, string, string]> = [
  ["anthropic", `key sk-ant-api03-${fake(40)}`, fake(40)],
  ["openai proj", `sk-proj-${fake(48)}`, fake(48)],
  ["github pat classic", `ghp_${fake(36)}`, fake(36)],
  ["github fine-grained", `github_pat_11ABCDEFG0${fake(70)}`, fake(70)],
  ["aws access key", `AKIA${fake(16, "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567")}`, fake(16, "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567")],
  ["aws secret (env)", `AWS_SECRET_ACCESS_KEY=${fake(40)}`, fake(40)],
  ["aws secret (spaced)", `aws_secret_access_key = ${fake(40)}`, fake(40)],
  ["slack bot", `xoxb-1234567890-${fake(24)}`, fake(24)],
  ["slack webhook", `https://hooks.slack.com/services/T0000/B0000/${fake(24)}`, fake(24)],
  ["google api", `AIza${fake(35)}`, fake(35)],
  ["mindcore api key", `mc_${fake(40)}`, fake(40)],
  ["mindcore oauth access", `mco_${fake(43)}`, fake(43)],
  ["mindcore oauth refresh", `mcr_${fake(43)}`, fake(43)],
  ["stripe live", `sk_live_${fake(24)}`, fake(24)],
  ["stripe restricted", `rk_live_${fake(24)}`, fake(24)],
  ["jwt", `eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.${fake(43)}`, fake(43)],
  ["bearer header", `Authorization: Bearer ${fake(40)}`, fake(40)],
  ["postgres url", "DATABASE_URL=postgres://admin:S3cr3tPassw0rd@db.example.com:5432/app", "S3cr3tPassw0rd"],
  ["mongodb url", "mongodb+srv://user:hunter2hunter2@cluster0.x.mongodb.net", "hunter2hunter2"],
  ["password json", `{"password": "hunter2hunter2"}`, "hunter2hunter2"],
  ["password yaml quoted", `password: "correct horse battery"`, "correct horse"],
  ["DB_PASSWORD env", "DB_PASSWORD=hunter2hunter2", "hunter2hunter2"],
  ["SECRET_KEY env", `SECRET_KEY=${fake(30)}`, fake(30)],
  ["client_secret", `client_secret=${fake(30)}`, fake(30)],
  ["token env", `GITHUB_TOKEN=${fake(30)}`, fake(30)],
  ["turkish şifre", "şifre: Gizli12345!", "Gizli12345"],
  ["turkish parola", "parolası Kedi2024!x", "Kedi2024"],
  ["npm token", `npm_${fake(36)}`, fake(36)],
  ["hf token", `hf_${fake(34)}`, fake(34)],
  ["gitlab pat", `glpat-${fake(20)}`, fake(20)],
  ["twilio", `SK${fake(32, "0123456789abcdef")}`, fake(32, "0123456789abcdef")],
  ["sendgrid", `SG.${fake(22)}.${fake(43)}`, fake(43)],
  ["azure conn str", `AccountKey=${fake(86)}==;EndpointSuffix=core.windows.net`, fake(86)],
  ["openssh private key", "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\n-----END OPENSSH PRIVATE KEY-----", "b3BlbnNzaC1rZXktdjEAAAAA"],
  ["truncated private key", `-----BEGIN RSA PRIVATE KEY-----\nMIIEow${fake(200)}`, fake(200)],
];

/** Maskelenmemesi gerekenler (yanlış pozitif kontrolü). */
const NOT_SECRETS: Array<[string, string]> = [
  ["sk- paket adı", "pip install sk-learn-extensions-for-the-win"],
  ["kısa parola örneği", "password=x"],
  ["kod: ortam değişkeni başvurusu", "const token = process.env.GITHUB_TOKEN;"],
  ["kod: sayaç alanı", "tokenBudget: 2000, token_count: 412"],
  ["Türkçe düzyazı", "şifre sıfırlama ekranı ve parola kuralları güncellendi"],
  ["zaten maskelenmiş", "GITHUB_TOKEN=[REDACTED:github-token]"],
];

for (const [name, text, secret] of SECRETS) {
  test(`redactSecrets yakalar: ${name}`, () => {
    const out = redactSecrets(text);
    assert.ok(out.redactions >= 1, `${name}: maskelenmedi → ${out.text}`);
    assert.ok(!out.text.includes(secret), `${name}: gizli parça kaldı → ${out.text}`);
  });
}

for (const [name, text] of NOT_SECRETS) {
  test(`redactSecrets dokunmaz: ${name}`, () => {
    const out = redactSecrets(text);
    assert.equal(out.redactions, 0, `${name}: yanlış pozitif → ${out.text}`);
    assert.equal(out.text, text);
  });
}

test("redactSecrets anahtar adını ve tırnakları korur", () => {
  assert.equal(redactSecrets(`{"password": "hunter2hunter2"}`).text, `{"password": "[REDACTED]"}`);
  assert.equal(redactSecrets("DB_PASSWORD=hunter2hunter2").text, "DB_PASSWORD=[REDACTED]");
  assert.equal(
    redactSecrets("postgres://admin:S3cr3tPassw0rd@db.example.com/app").text,
    "postgres://admin:[REDACTED]@db.example.com/app",
  );
});

test("redactDeep iç içe metin değerlerini maskeler, anahtarlara dokunmaz", () => {
  const input = { cwd: "/repo", env: { list: [`ghp_${fake(36)}`, 3] }, password: "DB_PASSWORD=hunter2hunter2" };
  const { value, redactions } = redactDeep(input);
  assert.equal(redactions, 2);
  assert.deepEqual(value, { cwd: "/repo", env: { list: ["[REDACTED:github-token]", 3] }, password: "DB_PASSWORD=[REDACTED]" });
});
