export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

export class BadRequest extends AppError {
  constructor(message: string) {
    super(400, "bad_request", message);
  }
}

export class Unauthorized extends AppError {
  constructor(message = "Kimlik doğrulanamadı") {
    super(401, "unauthorized", message);
  }
}

export class Forbidden extends AppError {
  constructor(message = "Yetkiniz yok") {
    super(403, "forbidden", message);
  }
}

export class NotFound extends AppError {
  constructor(message = "Bulunamadı") {
    super(404, "not_found", message);
  }
}

export class Conflict extends AppError {
  constructor(message: string) {
    super(409, "conflict", message);
  }
}

/** Askıya alınmış hesap: hiçbir yoldan (çerez, API anahtarı, MCP) erişemez. */
export class AccountSuspended extends AppError {
  constructor(message = "Hesabınız askıya alınmış") {
    super(403, "account_suspended", message);
  }
}
