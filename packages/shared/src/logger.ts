import pino, { type Logger, type LoggerOptions } from 'pino';
import {
  PINO_REDACT_PATHS,
  redactSensitiveObject,
  redactSensitiveText
} from './redaction.js';

export interface CreateLoggerOptions {
  readonly service: string;
  readonly level?: string;
  readonly destination?: pino.DestinationStream;
}

export function createLogger(options: CreateLoggerOptions): Logger {
  const pinoOptions: LoggerOptions = {
    level: options.level ?? process.env['LOG_LEVEL'] ?? 'info',
    base: {
      service: options.service
    },
    redact: {
      paths: PINO_REDACT_PATHS,
      censor: '[REDACTED]'
    },
    hooks: {
      logMethod(inputArgs, method) {
        const sanitizedArgs = inputArgs.map((arg) => {
          if (typeof arg === 'string') {
            return redactSensitiveText(arg);
          }
          if (typeof arg === 'object' && arg !== null) {
            return redactSensitiveObject(arg);
          }
          return arg;
        });
        return method.apply(this, sanitizedArgs as Parameters<typeof method>);
      }
    }
  };

  return options.destination
    ? pino(pinoOptions, options.destination)
    : pino(pinoOptions);
}
