import pino from 'pino';

export function createLogger(isTest: boolean) {
  return pino({
    level: isTest ? 'silent' : process.env.LOG_LEVEL || 'info',
    redact: {
      paths: ['req.headers.authorization', 'req.headers.cookie', 'req.headers["x-api-key"]', 'password', 'passwordHash'],
      censor: '[REDACTED]'
    }
  });
}

export type AppLogger = ReturnType<typeof createLogger>;
