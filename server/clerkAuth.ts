import { clerkMiddleware, getAuth } from "@clerk/express";
import type { Express, Request, RequestHandler } from "express";
import { storage } from "./storage.js";
import { getLocalUserId, isLocalAuthEnabled } from "./localAuth.js";

export function setupAuth(app: Express) {
  app.set("trust proxy", 1);

  if (isLocalAuthEnabled()) {
    console.warn("LOCAL_AUTH is on: Clerk is bypassed and 'Bearer local:<id>' tokens are trusted.");
    return;
  }

  app.use(
    clerkMiddleware({
      publishableKey:
        process.env.CLERK_PUBLISHABLE_KEY ??
        process.env.VITE_CLERK_PUBLISHABLE_KEY,
      secretKey: process.env.CLERK_SECRET_KEY,
    }),
  );
}

// Express 4 does not catch rejected promises from async handlers: an uncaught
// database error would crash the whole process. Forward it to next() instead.
function catchAsync(handler: RequestHandler): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}

export function getUserId(req: Request): string | null {
  if (isLocalAuthEnabled()) {
    return getLocalUserId(req.headers.authorization);
  }
  return getAuth(req).userId;
}

export const isAuthenticated: RequestHandler = (req, res, next) => {
  const userId = getUserId(req);
  if (!userId) {
    return res.status(401).json({ message: "Unauthorized" });
  }
  return next();
};

// Check if user is admin
export const isAdmin: RequestHandler = catchAsync(async (req, res, next) => {
  const userId = getUserId(req);
  if (!userId) {
    return res.status(401).json({ message: "Unauthorized" });
  }

  const dbUser = await storage.getUser(userId);
  if (!dbUser || dbUser.role !== "admin") {
    return res.status(403).json({ message: "Admin access required" });
  }

  return next();
});

// Check if user can create and organize tournaments
export const isOrganizer: RequestHandler = catchAsync(async (req, res, next) => {
  const userId = getUserId(req);
  if (!userId) {
    return res.status(401).json({ message: "Unauthorized" });
  }

  const dbUser = await storage.getUser(userId);
  if (!dbUser || !["organizer", "admin"].includes(dbUser.role)) {
    return res.status(403).json({ message: "Organizer access required" });
  }

  return next();
});

// Check if user owns resource or is admin
export const isOwnerOrAdmin = (
  getResourceOwnerId: (req: any) => Promise<string | string[] | null>,
): RequestHandler => {
  return catchAsync(async (req, res, next) => {
    const userId = getUserId(req);
    if (!userId) {
      return res.status(401).json({ message: "Unauthorized" });
    }

    const dbUser = await storage.getUser(userId);

    // Admin can access everything
    if (dbUser?.role === "admin") {
      return next();
    }

    const resourceOwnerId = await getResourceOwnerId(req);
    const owners = Array.isArray(resourceOwnerId) ? resourceOwnerId : [resourceOwnerId];
    if (owners.includes(userId)) {
      return next();
    }

    return res.status(403).json({ message: "Access denied" });
  });
};
