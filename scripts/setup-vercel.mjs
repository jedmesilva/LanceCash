import fs from "node:fs";
import path from "node:path";

const targetUrl = process.env.RAILWAY_API_URL || process.argv[2];
const vercelJsonPath = path.resolve(process.cwd(), "vercel.json");

if (!targetUrl) {
  if (fs.existsSync(vercelJsonPath)) {
    console.log("ℹ️  RAILWAY_API_URL não fornecida. Mantendo vercel.json existente.");
  } else {
    const defaultConfig = {
      $schema: "https://openapi.vercel.sh/vercel.json",
      framework: "vite",
      buildCommand: "npm run build --workspace=@workspace/lance-cash",
      outputDirectory: "artifacts/lance-cash/dist/public",
      rewrites: [
        {
          source: "/api/:path*",
          destination: "https://YOUR-RAILWAY-APP.up.railway.app/api/:path*",
        },
        {
          source: "/(.*)",
          destination: "/index.html",
        },
      ],
    };
    fs.writeFileSync(vercelJsonPath, JSON.stringify(defaultConfig, null, 2) + "\n");
    console.log("ℹ️  Criado vercel.json padrão com placeholder.");
  }
  process.exit(0);
}

let parsedUrl;
try {
  parsedUrl = new URL(targetUrl.startsWith("http") ? targetUrl : `https://${targetUrl}`);
} catch {
  console.error("❌ RAILWAY_API_URL inválida:", targetUrl);
  process.exit(1);
}

const origin = parsedUrl.origin;
const config = {
  $schema: "https://openapi.vercel.sh/vercel.json",
  framework: "vite",
  buildCommand: "npm run build --workspace=@workspace/lance-cash",
  outputDirectory: "artifacts/lance-cash/dist/public",
  rewrites: [
    {
      source: "/api/:path*",
      destination: `${origin}/api/:path*`,
    },
    {
      source: "/(.*)",
      destination: "/index.html",
    },
  ],
};

fs.writeFileSync(vercelJsonPath, JSON.stringify(config, null, 2) + "\n");
console.log(`✅ vercel.json configurado com sucesso! Proxy /api/* -> ${origin}`);
