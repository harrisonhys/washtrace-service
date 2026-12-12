type Level = "debug" | "info" | "warn" | "error";
const order: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export function createLogger(min: Level, environment: string) {
  const log = (level: Level, event: string, fields: Record<string, unknown> = {}) => {
    if (order[level] < order[min]) return;
    const line = JSON.stringify({
      timestamp: new Date().toISOString(),
      level,
      service: "washtrace",
      environment,
      event,
      ...fields,
    });
    (level === "error" || level === "warn" ? console.error : console.log)(line);
  };
  return {
    debug: (e: string, f?: Record<string, unknown>) => log("debug", e, f),
    info: (e: string, f?: Record<string, unknown>) => log("info", e, f),
    warn: (e: string, f?: Record<string, unknown>) => log("warn", e, f),
    error: (e: string, f?: Record<string, unknown>) => log("error", e, f),
  };
}

export type Logger = ReturnType<typeof createLogger>;
