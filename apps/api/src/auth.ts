import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import type { RequestHandler } from "express";
import type { Role } from "./types.js";

export interface Principal {
  subject: string;
  role: Role;
}

export type Authenticate = (authorization: string | undefined) => Promise<Principal | null>;

export function oidcAuthenticator(options: {
  issuer: string;
  audience: string;
  jwks: JWTVerifyGetKey;
}): Authenticate {
  return async (authorization) => {
    const match = /^Bearer ([^\s]+)$/i.exec(authorization ?? "");
    if (!match) return null;
    try {
      const { payload } = await jwtVerify(match[1], options.jwks, {
        issuer: options.issuer,
        audience: options.audience,
        algorithms: ["RS256"],
        requiredClaims: ["sub", "exp", "iat"]
      });
      if (!payload.sub || payload.typ !== "Bearer") return null;
      const resources = payload.resource_access;
      if (!resources || typeof resources !== "object" || Array.isArray(resources)) return null;
      const resource = (resources as Record<string, unknown>)[options.audience];
      if (!resource || typeof resource !== "object" || Array.isArray(resource)) return null;
      const roles = (resource as Record<string, unknown>).roles;
      if (!Array.isArray(roles)) return null;
      const role = (["admin", "developer", "viewer"] as const).find((candidate) => roles.includes(candidate));
      return role ? { subject: payload.sub, role } : null;
    } catch (error) {
      console.error("OIDC token verification failed:", error instanceof Error ? error.message : error);
      return null;
    }
  };
}

export function createOidcAuthenticator(issuer: string, audience: string, jwksUrl: string): Authenticate {
  return oidcAuthenticator({ issuer, audience, jwks: createRemoteJWKSet(new URL(jwksUrl)) });
}

export function requireAuthentication(authenticate: Authenticate): RequestHandler {
  return async (req, res, next) => {
    const principal = await authenticate(req.header("authorization"));
    if (!principal) return res.status(401).json({ error: "unauthorized" });
    res.locals.principal = principal;
    next();
  };
}
