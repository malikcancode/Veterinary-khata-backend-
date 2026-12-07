import type { NextFunction, Request, Response } from "express";
import type { ZodType } from "zod";
import { badRequest } from "../utils/http-error.js";

function formatIssues(issues: { path: PropertyKey[]; message: string }[]) {
  return issues.map((i) => ({ path: i.path.map(String).join("."), message: i.message }));
}

/** Validates req.body and replaces it with the parsed (coerced, stripped) value. */
export function validateBody(schema: ZodType) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const result = schema.safeParse(req.body ?? {});
    if (!result.success) {
      const issues = formatIssues(result.error.issues);
      return next(badRequest(issues[0]?.message ?? "Invalid request", issues));
    }
    req.body = result.data;
    next();
  };
}

/** Validates req.query; parsed result is stored on res.locals.query (Express 5 query is read-only). */
export function validateQuery(schema: ZodType) {
  return (req: Request, res: Response, next: NextFunction) => {
    const result = schema.safeParse(req.query ?? {});
    if (!result.success) {
      const issues = formatIssues(result.error.issues);
      return next(badRequest(issues[0]?.message ?? "Invalid query", issues));
    }
    res.locals.query = result.data;
    next();
  };
}
