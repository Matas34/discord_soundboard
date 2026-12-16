export class AppError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function badRequest(message: string, code = 'BAD_REQUEST'): AppError {
  return new AppError(400, code, message);
}

export function unauthorized(message = 'You must be logged in.'): AppError {
  return new AppError(401, 'UNAUTHORIZED', message);
}

export function forbidden(message = 'You do not have permission to do that.'): AppError {
  return new AppError(403, 'FORBIDDEN', message);
}

export function notFound(message = 'Not found.'): AppError {
  return new AppError(404, 'NOT_FOUND', message);
}

export function conflict(message = 'The requested operation conflicts with current state.'): AppError {
  return new AppError(409, 'CONFLICT', message);
}

export function locked(message = 'Data maintenance is in progress.'): AppError {
  return new AppError(423, 'LOCKED', message);
}

export function tooLarge(message = 'The file is too large.'): AppError {
  return new AppError(413, 'PAYLOAD_TOO_LARGE', message);
}

export function unprocessable(message: string, code = 'UNPROCESSABLE'): AppError {
  return new AppError(422, code, message);
}

export function badGateway(message = 'Upstream service failed.'): AppError {
  return new AppError(502, 'BAD_GATEWAY', message);
}
