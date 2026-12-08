import { defineRailway, project, service } from "railway/iac";

export default defineRailway((context) => {
  const api = service("Lance Cash API", {
    build:
      "npm run typecheck:libs && npm run typecheck --workspace=@workspace/api-server && npm run build --workspace=@workspace/api-server",
    start: "npm run start --workspace=@workspace/api-server",
    healthcheck: "/api/healthz",
    healthcheckTimeout: 120,
    env: {
      NODE_ENV: "production",
    },
  });

  return project(context.projectName ?? "Lance Cash", {
    resources: [api],
  });
});
