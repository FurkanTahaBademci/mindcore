/** Kullanıcıya gösterilecek hata (yığın izi basılmaz). */
export class CliError extends Error {
  constructor(
    message: string,
    readonly exitCode = 1,
  ) {
    super(message);
    this.name = "CliError";
  }
}

/** Oturum yok, süresi dolmuş ya da iptal edilmiş: kullanıcı yeniden giriş yapmalı. */
export class AuthRequired extends CliError {
  constructor(message = "Oturum geçersiz ya da süresi dolmuş. `mindcore login` çalıştırın.") {
    super(message, 2);
    this.name = "AuthRequired";
  }
}
