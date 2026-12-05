import cors from "cors";
import express from "express";
import { evaluateFlag } from "./evaluator.js";
import { Repository } from "./repository.js";
import { createFlagSchema, evaluateSchema, rollbackEnvironmentSchema, updateEnvironmentSchema } from "./validation.js";
import { Environment, environments } from "./types.js";
import { ZodError } from "zod";
import { FlagConfig } from "./types.js";
import { requireAuthentication, type Authenticate, type Principal } from "./auth.js";

export type EvaluationLogger = (entry: Record<string, unknown>) => void;

const defaultEvaluationLogger: EvaluationLogger = (entry) => console.log(JSON.stringify(entry));

// Legacy flags with no config for an environment are treated as enabled at 100%.
const legacyOpenConfig = (flagKey: string, environment: Environment): FlagConfig => ({
  enabled: true,
  killSwitch: false,
  allowlist: [],
  denylist: [],
  attributeRules: [],
  percentageRollout: 100,
  salt: `${flagKey}-${environment}`
});

const errorBody = (error: any) =>
  error instanceof ZodError
    ? {
        error: "validation_error",
        details: error.issues.map((i) => ({ path: i.path.join("."), message: i.message }))
      }
    : { error: error.message };

function handleError(error: unknown, res: express.Response) {
  if (error instanceof ZodError) return res.status(400).json(errorBody(error));
  if (error instanceof Error && error.message === "not_found") return res.status(404).json({ error: "not_found" });
  if (error instanceof Error && error.message.startsWith("version_conflict:")) {
    return res.status(409).json({ error: "version_conflict", currentVersion: Number(error.message.split(":")[1]) });
  }
  console.error("Request failed:", error);
  return res.status(500).json({ error: "internal_error" });
}

interface AppDeps {
  repository: Repository;
  authenticate?: Authenticate;
  oidc?: { url: string; realm: string; clientId: string };
  evaluationLogger?: EvaluationLogger;
}

export function createApp({ repository, authenticate = async () => null, oidc, evaluationLogger = defaultEvaluationLogger }: AppDeps) {
  const app = express();
  const allowedOrigins = new Set((process.env.CORS_ORIGINS ?? "http://localhost:5173,http://localhost:8080")
    .split(",").map((origin) => origin.trim()).filter(Boolean));
  const counts = new Map<string, number>();
  app.use((req, res, next) => {
    const area = req.path.startsWith("/api/admin") ? "admin" : req.path === "/api/evaluate" ? "evaluate" : "other";
    res.on("finish", () => {
      const key = `${area}:${Math.floor(res.statusCode / 100)}xx`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    });
    next();
  });
  app.use(cors({ origin: (origin, callback) => callback(null, !origin || allowedOrigins.has(origin)) }));
  app.use(express.json());

  app.get("/health", (_, res) => res.json({ ok: true }));
  app.get("/ready", async (_req, res) => {
    try {
      await repository.checkHealth();
      res.json({ ok: true });
    } catch (error) {
      console.error("Database readiness check failed:", error);
      res.status(503).json({ ok: false });
    }
  });
  app.get("/metrics", (_req, res) => {
    const samples = [...counts].map(([key, count]) => {
      const [area, status] = key.split(":");
      return `shipsafe_http_requests_total{area="${area}",status_class="${status}"} ${count}`;
    });
    res.type("text/plain").send([
      "# HELP shipsafe_http_requests_total HTTP responses by area and status class.",
      "# TYPE shipsafe_http_requests_total counter",
      ...samples,
      "# HELP shipsafe_process_uptime_seconds Process uptime in seconds.",
      "# TYPE shipsafe_process_uptime_seconds gauge",
      `shipsafe_process_uptime_seconds ${process.uptime()}`,
      ""
    ].join("\n"));
  });
  app.get("/api/auth/config", (_req, res) => {
    if (!oidc) return res.status(503).json({ error: "auth_not_configured" });
    res.json(oidc);
  });
  app.use("/api/admin", requireAuthentication(authenticate));

  app.get("/api/admin/flags", async (_req, res) => {
    const flags = await repository.listFlags();
    res.json(flags);
  });

  app.post("/api/admin/flags", async (req, res) => {
    try {
      const auth: Principal = res.locals.principal;
      if (auth.role === "viewer") return res.status(403).json({ error: "insufficient_role" });
      const input = createFlagSchema.parse(req.body);
      if (auth.role !== "admin" && input.environments.prod) return res.status(403).json({ error: "prod_requires_admin" });
      const created = await repository.createFlag({
        key: input.key,
        name: input.name,
        description: input.description,
        actor: auth.subject,
        envConfigs: input.environments
      });
      res.status(201).json(created);
    } catch (error: unknown) {
      return handleError(error, res);
    }
  });

  app.get("/api/admin/flags/:key", async (req, res) => {
    const flag = await repository.getFlag(req.params.key);
    if (!flag) return res.status(404).json({ error: "not_found" });
    res.json(flag);
  });

  app.put("/api/admin/flags/:key/environments/:environment", async (req, res) => {
    try {
      const auth: Principal = res.locals.principal;
      const environment = req.params.environment as Environment;
      if (!environments.includes(environment)) return res.status(400).json({ error: "invalid_environment" });
      if (environment === "prod" && auth.role !== "admin") return res.status(403).json({ error: "prod_requires_admin" });
      if (auth.role === "viewer") return res.status(403).json({ error: "insufficient_role" });
      const input = updateEnvironmentSchema.parse(req.body);
      const updated = await repository.updateFlagEnvironment({ key: req.params.key, environment, ...input, actor: auth.subject });
      res.json(updated);
    } catch (error: unknown) {
      return handleError(error, res);
    }
  });

  app.get("/api/admin/flags/:key/audit", async (req, res) => {
    const items = await repository.getAudit(req.params.key);
    res.json(items);
  });

  app.post("/api/admin/flags/:key/environments/:environment/rollback", async (req, res) => {
    try {
      const auth: Principal = res.locals.principal;
      const environment = req.params.environment as Environment;
      if (!environments.includes(environment)) return res.status(400).json({ error: "invalid_environment" });
      if (environment === "prod" && auth.role !== "admin") return res.status(403).json({ error: "prod_requires_admin" });
      if (auth.role === "viewer") return res.status(403).json({ error: "insufficient_role" });
      const input = rollbackEnvironmentSchema.parse(req.body);
      const history = await repository.getAudit(req.params.key);
      const target = history.find((item) => item.environment === environment && item.version === input.targetVersion);
      if (!target) return res.status(404).json({ error: "audit_version_not_found" });
      const updated = await repository.updateFlagEnvironment({
        key: req.params.key,
        environment,
        expectedVersion: input.expectedVersion,
        actor: auth.subject,
        reason: `Rollback to version ${input.targetVersion}: ${input.reason}`,
        config: target.afterConfig
      });
      return res.json(updated);
    } catch (error: unknown) {
      return handleError(error, res);
    }
  });

  app.post("/api/evaluate", async (req, res) => {
    try {
      const input = evaluateSchema.parse(req.body);
      const flag = await repository.getFlag(input.flagKey);
      if (!flag) return res.status(404).json({ error: "flag_not_found" });
      const environmentState = flag.environments[input.environment] ?? {
        environment: input.environment,
        version: 0,
        updatedAt: flag.updatedAt,
        updatedBy: "legacy",
        config: legacyOpenConfig(input.flagKey, input.environment)
      };
      const result = evaluateFlag(environmentState.config, input.flagKey, input.environment, input.context as any);
      evaluationLogger({
        type: "flag_evaluation",
        flagKey: input.flagKey,
        environment: input.environment,
        identifierType: result.identifierType,
        identifier: result.identifier,
        matchedRule: result.matchedRule,
        decision: result.enabled,
        reason: result.reason,
        timestamp: new Date().toISOString()
      });
      return res.json({
        flagKey: input.flagKey,
        environment: input.environment,
        enabled: result.enabled,
        reason: result.reason,
        matchedRule: result.matchedRule,
        ruleMatches: result.ruleMatches,
        configVersion: environmentState.version,
        evaluatedAt: new Date().toISOString()
      });
    } catch (error: unknown) {
      return handleError(error, res);
    }
  });

  return app;
}
