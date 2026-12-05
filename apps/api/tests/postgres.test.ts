import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { PgRepository } from "../src/repository.js";

describe.skipIf(!process.env.TEST_DATABASE_URL)("PostgreSQL integration", () => {
  it("shares current state across instances and records only successful concurrent updates and rollback", async () => {
    const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
    const key = `integration-${randomUUID()}`;
    const auth = async () => ({ subject: "test-subject", role: "admin" as const });
    const first = createApp({ repository: new PgRepository(pool), authenticate: auth, evaluationLogger: () => {} });
    const second = createApp({ repository: new PgRepository(pool), authenticate: auth, evaluationLogger: () => {} });
    try {
      const create = await request(first).post("/api/admin/flags").send({ key, name: "Integration" });
      expect(create.status).toBe(201);
      const config = create.body.environments.dev.config;
      const evalFlag = () => request(second).post("/api/evaluate").send({ flagKey: key, environment: "dev" });
      expect((await evalFlag()).body).toMatchObject({ enabled: false, configVersion: 1 });
      const update = () => request(first).put(`/api/admin/flags/${key}/environments/dev`)
        .send({ expectedVersion: 1, reason: "enable", config: { ...config, enabled: true, percentageRollout: 100 } });
      const results = await Promise.all([update(), update()]);
      expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
      expect((await evalFlag()).body).toMatchObject({ enabled: true, configVersion: 2 });
      const rollback = await request(first).post(`/api/admin/flags/${key}/environments/dev/rollback`)
        .send({ expectedVersion: 2, targetVersion: 1, reason: "restore" });
      expect(rollback.status).toBe(200);
      expect((await evalFlag()).body).toMatchObject({ enabled: false, configVersion: 3 });
      const audit = await request(second).get(`/api/admin/flags/${key}/audit`);
      expect(audit.body).toHaveLength(5);
      expect(audit.body[0]).toMatchObject({ version: 3, actor: "test-subject", reason: "Rollback to version 1: restore" });
      expect((await request(second).get("/ready")).status).toBe(200);
    } finally {
      await pool.query("delete from flags where key = $1", [key]);
      await pool.end();
    }
  });
});
