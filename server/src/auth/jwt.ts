import jwt from "jsonwebtoken";

export interface SessionClaims {
  userId: number;
  email: string;
}

export function signSession(claims: SessionClaims, secret: string): string {
  return jwt.sign(claims, secret, { expiresIn: "2h" });
}

export function verifySession(token: string, secret: string): SessionClaims | null {
  try {
    const decoded = jwt.verify(token, secret) as jwt.JwtPayload;
    if (typeof decoded.userId !== "number" || typeof decoded.email !== "string") {
      return null;
    }
    return { userId: decoded.userId, email: decoded.email };
  } catch {
    return null;
  }
}
