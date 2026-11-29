import type { NextFunction, Request, Response } from 'express';
import type { ServiceVerifier, VerifiedCaller } from './service-auth.js';

/**
 * Which calling service may use which scope. Anything not listed is denied.
 * Change this file (in a reviewed PR) to give a service new access.
 */
export const POLICY = {
  'questions:read': ['gateway'],
  'questions:read_answers': ['gateway'],
  'questions:write': ['qbank'],
  'attempts:write': ['gateway'],
  'progress:read': ['gateway'],
  'profiles:write': ['gateway'],
} as const satisfies Record<string, readonly string[]>;

export type Scope = keyof typeof POLICY;

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      caller?: VerifiedCaller;
    }
  }
}

/** Rejects any request that does not carry a valid service token. */
export function authenticateService(verifier: ServiceVerifier) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const header = req.header('authorization') ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!token) return res.status(401).json({ error: 'missing service token' });
    try {
      req.caller = await verifier.verify(token);
      next();
    } catch {
      res.status(401).json({ error: 'invalid service token' });
    }
  };
}

export function requireScope(scope: Scope) {
  return (req: Request, res: Response, next: NextFunction) => {
    const allowed: readonly string[] = POLICY[scope];
    if (!req.caller || !allowed.includes(req.caller.service)) {
      return res.status(403).json({ error: `caller may not use ${scope}` });
    }
    next();
  };
}

/** For routes that act on behalf of an end user. */
export function requireUser(req: Request, res: Response, next: NextFunction) {
  if (!req.caller?.user) return res.status(401).json({ error: 'end-user identity required' });
  next();
}
