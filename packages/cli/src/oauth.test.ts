import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildAuthorizeUrl,
  challengeFor,
  createVerifier,
  parseCallback,
  randomState,
  startLoopback,
  tokenResponseToCredentials,
} from "./oauth.ts";

test("PKCE: RFC 7636 Ek B örneği", () => {
  assert.equal(challengeFor("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
});

test("PKCE: verifier 43 karakter, base64url, her seferinde farklı", () => {
  const a = createVerifier();
  const b = createVerifier();
  assert.match(a, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(a, b);
  assert.match(challengeFor(a), /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(randomState(), randomState());
});

const meta = {
  issuer: "https://mc.example",
  authorization_endpoint: "https://mc.example/oauth/authorize",
  token_endpoint: "https://mc.example/oauth/token",
};

test("yetki adresi: S256, scope mcp, resource", () => {
  const u = new URL(
    buildAuthorizeUrl(meta, {
      clientId: "cid",
      redirectUri: "http://127.0.0.1:5555/callback",
      challenge: "ch",
      state: "st&x",
      resource: "https://mc.example/mcp",
    }),
  );
  assert.equal(u.origin + u.pathname, "https://mc.example/oauth/authorize");
  assert.equal(u.searchParams.get("response_type"), "code");
  assert.equal(u.searchParams.get("code_challenge_method"), "S256");
  assert.equal(u.searchParams.get("scope"), "mcp");
  assert.equal(u.searchParams.get("state"), "st&x");
  assert.equal(u.searchParams.get("resource"), "https://mc.example/mcp");
  assert.equal(u.searchParams.get("redirect_uri"), "http://127.0.0.1:5555/callback");
});

test("geri dönüş: state, iss ve hata denetimi", () => {
  const cb = (q: string) => new URL(`http://127.0.0.1:1/callback?${q}`);
  assert.equal(parseCallback(cb("code=abc&state=s1&iss=https%3A%2F%2Fmc.example"), "s1", "https://mc.example"), "abc");
  assert.equal(parseCallback(cb("code=abc&state=s1"), "s1", "https://mc.example"), "abc");
  assert.throws(() => parseCallback(cb("code=abc&state=s2"), "s1", "https://mc.example"), /state/);
  assert.throws(() => parseCallback(cb("code=abc&state=s1&iss=https%3A%2F%2Fevil"), "s1", "https://mc.example"), /iss/);
  assert.throws(() => parseCallback(cb("error=access_denied&state=s1"), "s1", "https://mc.example"), /reddedildi/);
  assert.throws(() => parseCallback(cb("state=s1"), "s1", "https://mc.example"), /code/);
});

test("belirteç yanıtı → kimlik", () => {
  const c = tokenResponseToCredentials({ access_token: "mco_a", refresh_token: "mcr_b", expires_in: 3600, scope: "mcp" }, "cid", 1000);
  assert.deepEqual(c, { clientId: "cid", accessToken: "mco_a", refreshToken: "mcr_b", expiresAt: 1000 + 3600_000, scope: "mcp" });
  assert.throws(() => tokenResponseToCredentials({ error: "invalid_grant" }, "cid"));
});

test("geri döngü sunucusu: yanlış state akışı bozmaz, doğru code döner", async () => {
  const lb = await startLoopback();
  try {
    assert.match(lb.redirectUri, /^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    const wait = lb.waitForCode("good", "https://mc.example", 5000);
    const bad = await fetch(`${lb.redirectUri}?code=x&state=bad`);
    assert.equal(bad.status, 400);
    await bad.text();
    const ok = await fetch(`${lb.redirectUri}?code=the-code&state=good&iss=https%3A%2F%2Fmc.example`);
    assert.equal(ok.status, 200);
    await ok.text();
    assert.equal(await wait, "the-code");
  } finally {
    lb.close();
  }
});
