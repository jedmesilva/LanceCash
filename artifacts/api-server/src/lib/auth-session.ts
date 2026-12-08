import { createHmac, randomBytes } from "node:crypto";
import { and, eq, gt } from "drizzle-orm";
import type { Request, RequestHandler, Response } from "express";
import { db, userSessionsTable } from "@workspace/db";
import {
  isMemoryMode,
  memoryCreateSession,
  memoryDeleteSession,
  memoryGetSession,
} from "./memory-store";

const cookieName = "lance_cash_session";
const sessionLifetimeMs = 30 * 24 * 60 * 60 * 1000;
const sessionTouchIntervalMs = 15 * 60 * 1000;
const devFallbackSecret = randomBytes(32).toString("hex");

function sessionKey(): string {
  return process.env.SESSION_SECRET || devFallbackSecret;
}

function hashToken(token: string): string {
  return createHmac("sha256", sessionKey()).update(token).digest("hex");
}

function cookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
  };
}

export function setAuthCookie(res: Response, token: string): void {
  res.cookie(cookieName, token, {
    ...cookieOptions(),
    maxAge: sessionLifetimeMs,
  });
}

export function clearAuthCookie(res: Response): void {
  res.clearCookie(cookieName, cookieOptions());
}

export function generateAuthSessionToken() {
  const token = randomBytes(32).toString("base64url");
  return { token, sessionId: hashToken(token) };
}

export async function createAuthSession(userId: string) {
  const { token, sessionId } = generateAuthSessionToken();
  if (isMemoryMode()) {
    await memoryCreateSession(sessionId, userId);
  } else {
    await db.insert(userSessionsTable).values({ sessionId, userId });
  }
  return { token, sessionId };
}

export async function resolveAuthSession(
  req: Request,
  res: Response,
): Promise<{ sessionId: string; userId: string } | null> {
  const token: unknown = req.cookies?.[cookieName];
  if (typeof token !== "string" || token.length < 40 || token.length > 100) {
    if (token !== undefined) clearAuthCookie(res);
    return null;
  }

  const sessionId = hashToken(token);
  const cutoff = new Date(Date.now() - sessionLifetimeMs);
  if (isMemoryMode()) {
    const session = await memoryGetSession(sessionId);
    if (!session || session.lastSeenAt <= cutoff) {
      clearAuthCookie(res);
      return null;
    }
    return { sessionId: session.sessionId, userId: session.userId };
  }

  const [session] = await db
    .select({
      sessionId: userSessionsTable.sessionId,
      userId: userSessionsTable.userId,
      lastSeenAt: userSessionsTable.lastSeenAt,
    })
    .from(userSessionsTable)
    .where(
      and(
        eq(userSessionsTable.sessionId, sessionId),
        gt(userSessionsTable.lastSeenAt, cutoff),
      ),
    )
    .limit(1);

  if (!session) {
    clearAuthCookie(res);
    return null;
  }

  if (Date.now() - session.lastSeenAt.getTime() >= sessionTouchIntervalMs) {
    await db
      .update(userSessionsTable)
      .set({ lastSeenAt: new Date() })
      .where(eq(userSessionsTable.sessionId, session.sessionId));
  }

  return session;
}

export async function revokeAuthSession(
  req: Request,
  res: Response,
): Promise<void> {
  const token: unknown = req.cookies?.[cookieName];
  if (typeof token === "string" && token.length >= 40 && token.length <= 100) {
    const sessionId = hashToken(token);
    if (isMemoryMode()) {
      await memoryDeleteSession(sessionId);
    } else {
      await db
        .delete(userSessionsTable)
        .where(eq(userSessionsTable.sessionId, sessionId));
    }
  }
  clearAuthCookie(res);
}

export const requireAuth: RequestHandler = async (req, res, next) => {
  const session = await resolveAuthSession(req, res);
  if (!session) {
    res.status(401).json({ error: "Entre na sua conta para continuar." });
    return;
  }

  res.locals.authSessionId = session.sessionId;
  res.locals.authUserId = session.userId;
  next();
};
