# Guia de Deploy: Lance Cash (Vercel + Railway)

Este repositório é um monorepo com suporte a workspaces nativos. Em ambas as plataformas, mantenha o diretório raiz (`.`).

---

## 1. Servidor / API no Railway (Faça Primeiro)

O Railway hospeda a API Node.js/Express, o banco de dados PostgreSQL e o servidor WebSocket em tempo real.

### Passos:
1. No Railway, crie um novo projeto e conecte este repositório do GitHub (Root Directory: `.`).
2. Adicione um serviço de banco de dados **PostgreSQL** no mesmo projeto do Railway (ou utilize um banco PostgreSQL externo, ex: Supabase ou Neon).
3. No serviço da API no Railway, configure as seguintes variáveis de ambiente:
   - `DATABASE_URL`: String de conexão fornecida pelo banco de dados PostgreSQL.
   - `SESSION_SECRET`: Uma string aleatória longa e segura (mínimo de 32 caracteres).
   - `NODE_ENV`: `production`
   - *(Nota: a variável `PORT` é injetada automaticamente pelo Railway, não precisa definir manualmente).*
4. Em **Settings -> Networking**, clique em **Generate Domain** para gerar o domínio público da sua API (ex: `https://lance-cash-production.up.railway.app`).
5. *(Opcional)* Para criar/atualizar as tabelas do banco automaticamente caso use um banco novo:
   ```bash
   DATABASE_URL="sua_string_de_conexao" npm run db:push
   ```
6. O healthcheck do serviço no Railway está configurado em `/api/healthz`.

---

## 2. Frontend na Vercel

A Vercel hospeda a Single Page Application (SPA) em Vite + React e encaminha as requisições `/api/*` via proxy reverso para o Railway, mantendo os cookies de autenticação no mesmo domínio e evitando bloqueios de navegadores.

### Passos:
1. Importe o repositório na Vercel com **Root Directory**: `.` (a raiz do projeto).
2. O arquivo `vercel.json` na raiz já está configurado com `outputDirectory: artifacts/lance-cash/dist/public` e regras de rewrite.
3. Configure as variáveis de ambiente no projeto da Vercel:
   - `RAILWAY_API_URL`: A URL HTTPS pública da sua API no Railway (ex: `https://lance-cash-production.up.railway.app` sem barra no final).
   - `VITE_AUCTION_WS_URL`: A URL WebSocket segura direta da sua API (ex: `wss://lance-cash-production.up.railway.app/ws`).
4. Se preferir atualizar o `vercel.json` diretamente antes do deploy:
   ```bash
   npm run config:vercel https://lance-cash-production.up.railway.app
   ```
5. Faça o Deploy na Vercel. Copie a URL gerada (ex: `https://lance-cash.vercel.app`).

---

## 3. Conectar a Vercel ao Railway (Passo Final)

Para que a conexão de WebSocket em tempo real seja aceita com segurança pelo Railway:
1. Acesse o serviço da API no Railway -> **Variables**.
2. Adicione ou atualize a variável:
   - `CORS_ALLOWED_ORIGINS`: `https://lance-cash.vercel.app` (sua URL da Vercel, sem barra no final. Se tiver domínios customizados ou de preview, separe por vírgula).
3. O Railway reiniciará automaticamente o serviço com a nova permissão e o sistema estará 100% operacional em tempo real.
