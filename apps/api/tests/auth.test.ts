import { generateKeyPair, SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../src/app.js";
import { oidcAuthenticator } from "../src/auth.js";
import { MemoryRepository } from "../src/repository.js";

describe("OIDC authentication", () => {
  it("verifies signatures, issuer, audience, expiration, token type, roles, and audit identity", async () => {
    const { publicKey, privateKey } = await generateKeyPair("RS256");
    const { privateKey: otherKey } = await generateKeyPair("RS256");
    const issuer = "https://identity.example.test/realms/shipsafe";
    const audience = "shipsafe-api";
    const sign = async (options: { role?: string; issuer?: string; audience?: string; expires?: string; typ?: string; otherKey?: boolean } = {}) =>
      new SignJWT({
        typ: options.typ ?? "Bearer",
        resource_access: { [audience]: { roles: [options.role ?? "developer"] } }
      }).setProtectedHeader({ alg: "RS256" })
        .setIssuer(options.issuer ?? issuer)
        .setAudience(options.audience ?? audience)
        .setSubject("verified-subject")
        .setIssuedAt()
        .setExpirationTime(options.expires ?? "5m")
        .sign(options.otherKey ? otherKey : privateKey);
    const authenticate = oidcAuthenticator({ issuer, audience, jwks: async () => publicKey });
    const app = createApp({ repository: new MemoryRepository(), authenticate });
    expect((await request(app).get("/api/admin/flags").set("x-role", "admin")).status).toBe(401);
    for (const token of [
      await sign({ issuer: "https://wrong.test" }),
      await sign({ audience: "wrong" }),
      await sign({ expires: "-1s" }),
      await sign({ otherKey: true }),
      await sign({ typ: "ID" }),
      await sign({ role: "other" })
    ]) {
      expect((await request(app).get("/api/admin/flags").set("Authorization", `Bearer ${token}`)).status).toBe(401);
    }
    const developer = await sign();
    const create = await request(app).post("/api/admin/flags").set("Authorization", `Bearer ${developer}`)
      .send({ key: "auth-test", name: "Auth test", actor: "forged" });
    expect(create.status).toBe(201);
    expect(create.body.environments.dev.updatedBy).toBe("verified-subject");
    const prod = await request(app).put("/api/admin/flags/auth-test/environments/prod")
      .set("Authorization", `Bearer ${developer}`).send({});
    expect(prod.status).toBe(403);
    const viewer = await sign({ role: "viewer" });
    expect((await request(app).get("/api/admin/flags").set("Authorization", `Bearer ${viewer}`)).status).toBe(200);
    expect((await request(app).post("/api/admin/flags").set("Authorization", `Bearer ${viewer}`).send({})).status).toBe(403);
    const forbiddenCreate = await request(app).post("/api/admin/flags").set("Authorization", `Bearer ${developer}`)
      .send({ key: "prod-test", name: "Prod test", environments: { prod: create.body.environments.prod.config } });
    expect(forbiddenCreate.status).toBe(403);
  });
});
