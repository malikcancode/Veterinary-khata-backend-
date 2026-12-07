import cookieParser from "cookie-parser";
import cors from "cors";
import express from "express";
import helmet from "helmet";
import mongoose from "mongoose";
import morgan from "morgan";
import { env } from "./config/env.js";
import { ensureReady } from "./config/ready.js";
import { errorHandler, notFoundHandler } from "./middleware/error-handler.js";
import { api } from "./routes/index.js";

export function createApp() {
  const app = express();
  app.set("trust proxy", 1);
  app.disable("x-powered-by");

  app.use(helmet({ crossOriginResourcePolicy: { policy: "same-site" } }));
  app.use(cors({ origin: env.clientOrigins, credentials: true }));
  app.use(express.json({ limit: "1mb" }));
  app.use(cookieParser());
  if (!env.isProduction) app.use(morgan("dev"));

  app.get("/", (_req, res) => {
    res.json({
      ok: true,
      service: "vet-backend",
      health: "/api/healthz",
      api: "/api",
    });
  });

  app.get("/api/healthz", async (_req, res) => {
    try {
      await ensureReady();
    } catch (error: unknown) {
      return res.status(503).json({
        ok: false,
        service: "vet-backend",
        database: "error",
        message: error instanceof Error ? error.message : "Database unavailable",
      });
    }
    const connected = mongoose.connection.readyState === 1;
    res.status(connected ? 200 : 503).json({
      ok: connected,
      service: "vet-backend",
      database: connected ? "connected" : "disconnected",
    });
  });

  app.use(async (req, res, next) => {
    if (req.path === "/" || req.path === "/api/healthz") return next();
    try {
      await ensureReady();
      next();
    } catch (error) {
      next(error);
    }
  });

  app.use("/api", api);
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
