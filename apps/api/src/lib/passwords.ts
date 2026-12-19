import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from "node:crypto";
import { AppError } from "@mindcore/core";

/**
 * Şifre özeti: Node scrypt (ek bağımlılık yok).
 * Biçim: scrypt$N$r$p$<tuz base64url>$<özet base64url> — parametreler özetle birlikte saklanır,
 * böylece ileride maliyet artırılsa da eski özetler doğrulanabilir.
 */
const N = 2 ** 15;
const R = 8;
const P = 1;
const KEYLEN = 64;
const MAXMEM = 128 * 1024 * 1024;

/**
 * Aynı anda en fazla bu kadar scrypt çalışır (her biri ~32 MiB bellek + bir libuv iş parçacığı).
 * Doluysa istek kuyruğa alınmaz, hemen 429 rate_limited döner: giriş seli belleği ve
 * iş parçacığı havuzunu tüketemez.
 */
export const MAX_CONCURRENT_SCRYPT = 4;
let activeScrypt = 0;

export const scryptBusy = () =>
  new AppError(429, "rate_limited", "Sunucu şu anda çok meşgul. Lütfen biraz sonra tekrar deneyin.");

function derive(password: string, salt: Buffer, keylen: number, opts: ScryptOptions): Promise<Buffer> {
  if (activeScrypt >= MAX_CONCURRENT_SCRYPT) return Promise.reject(scryptBusy());
  activeScrypt++;
  return new Promise<Buffer>((resolve, reject) =>
    scrypt(password.normalize("NFKC"), salt, keylen, { ...opts, maxmem: MAXMEM }, (err, key) =>
      err ? reject(err) : resolve(key),
    ),
  ).finally(() => {
    activeScrypt--;
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password, salt, KEYLEN, { N, r: R, p: P });
  return ["scrypt", N, R, P, salt.toString("base64url"), key.toString("base64url")].join("$");
}

/** Sabit zamanlı karşılaştırma. Bozuk özet her zaman false döner. */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [alg, n, r, p, saltB64, keyB64] = stored.split("$");
  if (alg !== "scrypt" || !saltB64 || !keyB64) return false;
  const expected = Buffer.from(keyB64, "base64url");
  const actual = await derive(password, Buffer.from(saltB64, "base64url"), expected.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
  });
  return expected.length > 0 && timingSafeEqual(actual, expected);
}

/**
 * Kullanıcı bulunamadığında da aynı süre harcansın diye (zamanlama ile e-posta keşfini önler)
 * karşılaştırılan sahte özet. Modül yüklenirken bir kez üretilir.
 */
let dummy: Promise<string> | undefined;
export const dummyPasswordHash = () =>
  (dummy ??= hashPassword(randomBytes(16).toString("hex")).catch((err) => {
    dummy = undefined; // meşguliyet yüzünden başarısız olduysa sonraki çağrı yeniden dener
    throw err;
  }));
