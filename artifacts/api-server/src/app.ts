import fs from "node:fs";
import path from "node:path";
import express, { type Express } from "express";
import cookieParser from "cookie-parser";
import cors from "cors";
import pinoHttp from "pino-http";
import router from "./routes";
import { logger } from "./lib/logger";
import { isConfiguredOrigin } from "./lib/origin";

const app: Express = express();

app.set("trust proxy", 1);

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);
app.use(
  cors({
    origin(origin, callback) {
      callback(null, isConfiguredOrigin(origin) ? origin : false);
    },
    credentials: true,
  }),
);
app.use(cookieParser());
app.use(express.json({ limit: "32kb", inflate: false }));
app.use(
  express.urlencoded({
    extended: true,
    limit: "16kb",
    inflate: false,
  }),
);

app.use("/api", router);

const candidatePublicDirs = [
  path.resolve(process.cwd(), "artifacts/lance-cash/dist/public"),
  path.resolve(process.cwd(), "../lance-cash/dist/public"),
];
const clientDistDir = candidatePublicDirs.find((dir) =>
  fs.existsSync(path.join(dir, "index.html")),
);

if (clientDistDir) {
  app.use(express.static(clientDistDir));
  app.use((req, res, next) => {
    if (
      (req.method !== "GET" && req.method !== "HEAD") ||
      req.path.startsWith("/api") ||
      req.path.startsWith("/ws")
    ) {
      next();
      return;
    }
    res.sendFile(path.join(clientDistDir, "index.html"));
  });
}

export default app;
