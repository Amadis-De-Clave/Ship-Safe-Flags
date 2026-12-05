import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { MemoryRepository } from "../src/repository.js";
import type { Role } from "../src/types.js";

const createTestApp: typeof createApp = (deps) => createApp({
  ...deps,
  authenticate: async (authorization) => {
    const role = authorization?.replace("Bearer ", "") ?? "viewer";
    if (!["viewer", "developer", "admin"].includes(role)) return null;
    return { subject: "verified-user", role: role as Role };
  }
});

describe("admin and evaluation APIs", () => {
  it("reports liveness, database readiness, and bounded request metrics", async () => {
    const repository = new MemoryRepository();
    const app = createTestApp({ repository });
    expect((await request(app).get("/health")).status).toBe(200);
    expect((await request(app).get("/ready")).body).toEqual({ ok: true });
    expect((await request(app).get("/metrics")).text).toContain('shipsafe_http_requests_total{area="other",status_class="2xx"}');
    const trusted = await request(app).options("/api/evaluate").set("Origin", "http://localhost:5173")
      .set("Access-Control-Request-Method", "POST");
    expect(trusted.headers["access-control-allow-origin"]).toBe("http://localhost:5173");
    const untrusted = await request(app).options("/api/evaluate").set("Origin", "https://untrusted.example")
      .set("Access-Control-Request-Method", "POST");
    expect(untrusted.headers["access-control-allow-origin"]).toBeUndefined();

    repository.checkHealth = async () => { throw new Error("database unavailable"); };
    const logError = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect((await request(app).get("/health")).status).toBe(200);
      expect((await request(app).get("/ready")).status).toBe(503);
    } finally {
      logError.mockRestore();
    }
  });

  it("creates, updates, audits, and evaluates a flag", async () => {
    const app = createTestApp({ repository: new MemoryRepository() });

    const createRes = await request(app)
      .post("/api/admin/flags")
      .set("Authorization", "Bearer admin")
      .send({
        key: "new-checkout",
        name: "New Checkout",
        description: "roll out checkout",
        actor: "alice",
        environments: {
          prod: {
            enabled: true,
            killSwitch: false,
            allowlist: ["user_123"],
            denylist: [],
            attributeRules: [{ attribute: "country", operator: "in", values: ["US", "CA"] }],
            percentageRollout: 20,
            salt: "new-checkout-prod"
          }
        }
      });

    expect(createRes.status).toBe(201);
    expect(createRes.body.key).toBe("new-checkout");

    const updateRes = await request(app)
      .put("/api/admin/flags/new-checkout/environments/prod")
      .set("Authorization", "Bearer admin")
      .send({
        actor: "bob",
        reason: "increase rollout",
        expectedVersion: 1,
        config: {
          enabled: true,
          killSwitch: false,
          allowlist: ["user_123"],
          denylist: [],
          attributeRules: [{ attribute: "country", operator: "in", values: ["US", "CA"] }],
          percentageRollout: 40,
          salt: "new-checkout-prod"
        }
      });

    expect(updateRes.status).toBe(200);
    expect(updateRes.body.version).toBe(2);

    const evalRes = await request(app)
      .post("/api/evaluate")
      .send({
        flagKey: "new-checkout",
        environment: "prod",
        context: { userId: "user_123", attributes: { country: "US" } }
      });

    expect(evalRes.status).toBe(200);
    expect(evalRes.body.enabled).toBe(true);

    const auditRes = await request(app).get("/api/admin/flags/new-checkout/audit");
    expect(auditRes.status).toBe(200);
    expect(auditRes.body[0].version).toBe(2);
  });

  it("returns 409 on optimistic concurrency conflict", async () => {
    const app = createTestApp({ repository: new MemoryRepository() });
    await request(app)
      .post("/api/admin/flags")
      .set("Authorization", "Bearer developer")
      .send({
        key: "search-v2",
        name: "Search v2",
        description: "",
        actor: "alice"
      });

    const conflict = await request(app)
      .put("/api/admin/flags/search-v2/environments/dev")
      .set("Authorization", "Bearer developer")
      .send({
        actor: "alice",
        reason: "stale editor",
        expectedVersion: 999,
        config: {
          enabled: true,
          killSwitch: false,
          allowlist: [],
          denylist: [],
          attributeRules: [],
          percentageRollout: 100,
          salt: "search-v2-dev"
        }
      });

    expect(conflict.status).toBe(409);
  });

  const validConfig = {
    enabled: true,
    killSwitch: false,
    allowlist: [],
    denylist: [],
    attributeRules: [],
    percentageRollout: 50,
    salt: "s"
  };

  it("restores a historical snapshot as a new audited version and evaluates the new version", async () => {
    const app = createTestApp({ repository: new MemoryRepository(), evaluationLogger: () => {} });
    const created = await request(app).post("/api/admin/flags").set("Authorization", "Bearer developer").send({
      key: "rollback-flag", name: "Rollback", actor: "alice",
      environments: { dev: { ...validConfig, percentageRollout: 100 } }
    });
    const original = created.body.environments.dev.config;
    const update = await request(app).put("/api/admin/flags/rollback-flag/environments/dev").set("Authorization", "Bearer developer").send({
      actor: "bob", reason: "disable", expectedVersion: 1, config: { ...original, enabled: false }
    });
    expect(update.status).toBe(200);
    const evaluate = () => request(app).post("/api/evaluate").send({ flagKey: "rollback-flag", environment: "dev" });
    expect((await evaluate()).body.enabled).toBe(false);

    const restored = await request(app).post("/api/admin/flags/rollback-flag/environments/dev/rollback")
      .set("Authorization", "Bearer developer").send({ actor: "carol", reason: "recover", expectedVersion: 2, targetVersion: 1 });
    expect(restored.status).toBe(200);
    expect(restored.body).toMatchObject({ version: 3, updatedBy: "verified-user", config: original });
    expect((await evaluate()).body).toMatchObject({ enabled: true, configVersion: 3 });
    const audit = await request(app).get("/api/admin/flags/rollback-flag/audit");
    expect(audit.body[0]).toMatchObject({
      version: 3, actor: "verified-user", action: "update", reason: "Rollback to version 1: recover",
      beforeConfig: { ...original, enabled: false }, afterConfig: original
    });
  });

  it("rejects unauthorized, stale, invalid and unavailable rollback requests without changing history", async () => {
    const app = createTestApp({ repository: new MemoryRepository(), evaluationLogger: () => {} });
    await request(app).post("/api/admin/flags").set("Authorization", "Bearer developer").send({
      key: "protected-flag", name: "Protected", actor: "alice"
    });
    await request(app).put("/api/admin/flags/protected-flag/environments/dev").set("Authorization", "Bearer developer").send({
      actor: "alice", reason: "change", expectedVersion: 1, config: validConfig
    });
    const path = "/api/admin/flags/protected-flag/environments/dev/rollback";
    const body = { actor: "alice", reason: "undo", expectedVersion: 2, targetVersion: 1 };
    expect((await request(app).post(path).send(body)).status).toBe(403);
    expect((await request(app).post("/api/admin/flags/protected-flag/environments/prod/rollback")
      .set("Authorization", "Bearer developer").send(body)).body.error).toBe("prod_requires_admin");
    expect((await request(app).post(path).set("Authorization", "Bearer developer").send({ ...body, reason: " " })).status).toBe(400);
    expect((await request(app).post(path).set("Authorization", "Bearer developer").send({ ...body, targetVersion: 999 })).status).toBe(404);
    expect((await request(app).post("/api/admin/flags/protected-flag/environments/staging/rollback")
      .set("Authorization", "Bearer developer").send({ ...body, targetVersion: 2 })).status).toBe(404);
    const stale = await request(app).post(path).set("Authorization", "Bearer developer").send({ ...body, expectedVersion: 1 });
    expect(stale.status).toBe(409);
    expect(stale.body.currentVersion).toBe(2);
    const flag = await request(app).get("/api/admin/flags/protected-flag");
    expect(flag.body.environments.dev.version).toBe(2);
    const audit = await request(app).get("/api/admin/flags/protected-flag/audit");
    expect(audit.body).toHaveLength(4);
  });

  it("rejects malformed rollout, email and domain inputs with clear errors", async () => {
    const app = createTestApp({ repository: new MemoryRepository() });
    const post = (config: object) =>
      request(app)
        .post("/api/admin/flags")
        .set("Authorization", "Bearer developer")
        .send({ key: "bad-input", name: "Bad", actor: "a", environments: { dev: config } });

    const rollout = await post({ ...validConfig, percentageRollout: 101 });
    expect(rollout.status).toBe(400);
    expect(rollout.body.error).toBe("validation_error");
    expect(JSON.stringify(rollout.body.details)).toContain("between 0 and 100");

    const email = await post({ ...validConfig, allowEmails: ["not-an-email"] });
    expect(email.status).toBe(400);
    expect(JSON.stringify(email.body.details)).toContain("valid email");

    const domain = await post({ ...validConfig, denyEmailDomains: ["bad domain"] });
    expect(domain.status).toBe(400);

    const env = await request(app)
      .put("/api/admin/flags/x/environments/qa")
      .set("Authorization", "Bearer developer")
      .send({});
    expect(env.status).toBe(400);
    expect(env.body.error).toBe("invalid_environment");

    const evalEnv = await request(app).post("/api/evaluate").send({ flagKey: "x", environment: "qa" });
    expect(evalEnv.status).toBe(400);
    expect(evalEnv.body.error).toBe("validation_error");
  });

  it("evaluates with email targeting, logs structured masked entries", async () => {
    const logs: Record<string, unknown>[] = [];
    const app = createTestApp({ repository: new MemoryRepository(), evaluationLogger: (e) => logs.push(e) });
    const created = await request(app)
      .post("/api/admin/flags")
      .set("Authorization", "Bearer developer")
      .send({
        key: "email-flag",
        name: "Email",
        actor: "a",
        environments: { dev: { ...validConfig, percentageRollout: 0, allowEmailDomains: ["Acme.com"] } }
      });
    expect(created.status).toBe(201);
    expect(created.body.environments.dev.config.allowEmailDomains).toEqual(["acme.com"]);

    const res = await request(app)
      .post("/api/evaluate")
      .send({ flagKey: "email-flag", environment: "dev", context: { email: "jane@acme.com" } });
    expect(res.body.enabled).toBe(true);
    expect(res.body.matchedRule).toBe("allow");
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ flagKey: "email-flag", environment: "dev", identifier: "j***@acme.com", matchedRule: "allow", decision: true });
    expect(typeof logs[0].timestamp).toBe("string");
    expect(JSON.stringify(logs[0])).not.toContain("jane@acme.com");

    const miss = await request(app)
      .post("/api/evaluate")
      .send({ flagKey: "email-flag", environment: "prod", context: { email: "jane@acme.com" } });
    expect(miss.body.enabled).toBe(false);
  });

  it("accepts legacy payloads without rollout or new fields", async () => {
    const app = createTestApp({ repository: new MemoryRepository(), evaluationLogger: () => {} });
    const { percentageRollout: _p, ...legacy } = validConfig;
    const created = await request(app)
      .post("/api/admin/flags")
      .set("Authorization", "Bearer developer")
      .send({ key: "legacy", name: "Legacy", actor: "a", environments: { dev: legacy } });
    expect(created.status).toBe(201);
    const res = await request(app).post("/api/evaluate").send({ flagKey: "legacy", environment: "dev" });
    expect(res.body.enabled).toBe(true);
  });
});
