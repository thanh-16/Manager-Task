# TeamDesk — Không Gian Tài Liệu & Quản Lý Task Nội Bộ

Ứng dụng workspace nội bộ theo phong cách Notion dành cho team **10–20 người**, xây dựng clean-room với **Fullstack TypeScript Strict Monorepo** (`React 19 + Vite + Tailwind CSS v4 + TipTap + @dnd-kit` | `Hono + Drizzle ORM + Native WebSocket (ws)` | `PostgreSQL 16 Docker`) và tích hợp sẵn **Agent Push API (`/api/v1/agent/*`)** cho **Antigravity** đẩy trực tiếp Task & tài liệu Markdown vào bảng của team.

## Tính Năng Chính
- **Xác thực nội bộ & RBAC 3 cấp (`Admin / Member / Viewer`)**: JWT (`HttpOnly Cookie` + `Bearer`), xác thực thành viên trực tiếp từ PostgreSQL, thu hồi phiên qua `token_version`, cô lập dữ liệu theo workspace và Private Space (`space_members`).
- **Tài liệu phân cấp & Block Editor (TipTap)**: Cây trang lồng nhau nhiều cấp trong Space, thu gọn Sidebar (`Ctrl+\`), Slash Command Menu (`/`), Heading/Checklist/Code Block/Callout, tự động lưu có kiểm soát xung đột phiên bản (`row_version` -> `409 Conflict`), khóa trang chống sửa nhầm (`is_locked` -> `403`), Thùng rác & Khôi phục.
- **Task Database 4 chế độ xem (`Kanban Board / Table / List / Timeline Gantt`)**: Kéo thả thẻ Kanban cập nhật `O(1)` bằng Fractional Indexing (`COLLATE "C"`), chế độ **Timeline Gantt** theo trục `start_date -> due_date` (zoom Tuần/Tháng/Quý, vạch Hôm nay, đặt lịch nhanh), lọc/sắp xếp an toàn, mỗi Task gắn 1-to-1 với 1 Page mở dạng **Side-Peek Drawer** kèm **Comments & Resolve**.
- **Kho Template mẫu (Notion-style Templates)**: 6 mẫu dựng sẵn (*Sprint Spec, Meeting Notes, RFC/ADR, Retrospective, Bug Report, Feature Task*) + lưu trang/task bất kỳ thành mẫu riêng của workspace trong bảng 3NF `templates`, xem trước nội dung và áp dụng 1-click.
- **Tìm kiếm tức thì (`Ctrl+K` / `Ctrl+P`)**: PostgreSQL `tsvector` GENERATED + chỉ mục GIN và trigram không dấu tiếng Việt (`pg_trgm` + `unaccent`) trên cả tài liệu, bảng và task.
- **Realtime WebSocket (`/ws`)**: Đồng bộ tức thì kéo thẻ Kanban, task mới từ AI Agent/MCP, cây trang, bình luận và Presence avatar đang xem cùng trang.
- **Dual MCP Server (Local Stdio `@teamdesk/mcp` + Remote Streamable HTTP `/mcp`) & Agent Push API (`/api/v1/agent/*`)**: Kết nối trực tiếp **Antigravity / Cursor / Claude Desktop** qua 11 MCP tools phân quyền scope (`tasks:read/write`, `pages:read/write`, `comments:write`), xác thực API Key băm `SHA-256` (`timingSafeEqual`), hỗ trợ `Idempotency-Key` chống trùng lặp.

## Khởi Chạy Nhanh Từ Clean Clone (Local Dev)

Yêu cầu: **Docker Desktop** (hoặc Docker Engine) đang chạy và **Node.js >= 20**.

```bash
# 1. Tạo tệp môi trường .env, cài đặt dependencies, build shared package & khởi chạy PostgreSQL 16
# macOS / Linux:
cp .env.example .env
# Windows PowerShell:
# Copy-Item .env.example .env

npm install
npm run build -w packages/shared
docker compose up -d --wait

# 2. Chạy migration 3NF (14 bảng nghiệp vụ + _schema_migrations = 15 bảng) & seed tài khoản mẫu
# Yêu cầu PostgreSQL extensions (tự tạo trong migration): pgcrypto, pg_trgm, unaccent
npm run db:migrate
npm run db:seed

# 3. Khởi chạy đồng thời API (:4000) và Web (:5173)
# scripts/dev.mjs tự đọc API_PORT/WEB_PORT từ .env và tự build @teamdesk/shared nếu thiếu dist/
npm run dev
```

Mở trình duyệt tại **http://localhost:5173** (API OpenAPI 3.1: `http://127.0.0.1:4000/openapi.json` khi `ENABLE_OPENAPI=true`).

### Tài Khoản Mẫu (Seed — Chỉ Dùng Cho Dev/Test)
| Vai trò | Email | Mật khẩu |
| :--- | :--- | :--- |
| **Admin** | `admin@teamdesk.local` | `Admin@123456` |
| **Member** | `member@teamdesk.local` | `Member@123456` |
| **Viewer** | `viewer@teamdesk.local` | `Viewer@123456` |

## Đẩy Task Từ Antigravity Vào Kanban Board

1. Đăng nhập bằng tài khoản **Admin** -> vào **Team & Agent Keys** (`/settings/integrations`) -> tạo API Key mới (copy khóa `tdk_...` hiển thị 1 lần).
2. Thiết lập biến môi trường `TEAMDESK_AGENT_API_KEY` (khuyến nghị thay vì truyền `--api-key` trực tiếp để không lộ secret trong lịch sử shell):

```bash
# Bash / Zsh
export TEAMDESK_API_URL="http://127.0.0.1:4000"
export TEAMDESK_AGENT_API_KEY="tdk_YOUR_KEY"

# Xem hướng dẫn đầy đủ (không cần API key)
node scripts/agent_push_task.mjs --help

# Lấy databaseId của các bảng hiện có
node scripts/agent_push_task.mjs --list-databases

# Đẩy task mới kèm tệp đặc tả Markdown nhiều dòng (tự sinh Idempotency-Key xác định để retry an toàn)
node scripts/agent_push_task.mjs \
  --database-id "<DATABASE_UUID>" \
  --title "Hoàn thiện module báo cáo Sprint" \
  --status todo \
  --priority high \
  --assignee member@teamdesk.local \
  --markdown-file ./docs/sprint-report-spec.md
```

```powershell
# Windows PowerShell
$env:TEAMDESK_API_URL = "http://127.0.0.1:4000"
$env:TEAMDESK_AGENT_API_KEY = "tdk_YOUR_KEY"

node scripts/agent_push_task.mjs --list-databases
node scripts/agent_push_task.mjs `
  --database-id "<DATABASE_UUID>" `
  --title "Hoàn thiện module báo cáo Sprint" `
  --status todo `
  --priority high `
  --assignee member@teamdesk.local `
  --markdown "Kiểm tra đường dẫn C:\new_folder và báo cáo kết quả"
```

> Lưu ý: Cờ `--markdown` giữ nguyên chuỗi literal (không phá đường dẫn Windows hay code block). Với đặc tả nhiều dòng, dùng `--markdown-file <path>` (hoặc bật `--unescape-newlines` nếu thực sự muốn chuyển `\n`).

## Kết Nối TeamDesk MCP Server (Antigravity / Cursor / Claude Desktop)

TeamDesk hỗ trợ đồng thời **2 giao thức MCP** dùng chung bộ **11 tools** (`teamdesk_list_spaces`, `teamdesk_list_databases`, `teamdesk_list_tasks`, `teamdesk_create_task`, `teamdesk_update_task`, `teamdesk_list_pages`, `teamdesk_get_page`, `teamdesk_create_page`, `teamdesk_update_page`, `teamdesk_add_comment`, `teamdesk_list_templates`):

### Cách A — Remote Streamable HTTP (`/mcp` trên Render)
1. Vào **Team & Agent Keys** (`/settings/integrations`) -> tạo API Key mới (`tdk_...`).
2. Cấu hình trong MCP client (`~/.gemini/config/mcp_config.json` hoặc Cursor):
```json
{
  "mcpServers": {
    "teamdesk": {
      "url": "https://teamdesk-workspace.onrender.com/mcp",
      "headers": {
        "X-API-Key": "${env:TEAMDESK_AGENT_API_KEY}"
      }
    }
  }
}
```

### Cách B — Local Stdio MCP (`packages/mcp` dùng `@modelcontextprotocol/sdk`)
```bash
npm run build -w packages/shared
npm run build -w packages/mcp
```
```json
{
  "mcpServers": {
    "teamdesk": {
      "command": "node",
      "args": ["<DUONG_DAN_TUYET_DOI>/packages/mcp/dist/index.js"],
      "env": {
        "TEAMDESK_API_URL": "https://teamdesk-workspace.onrender.com",
        "TEAMDESK_AGENT_API_KEY": "${env:TEAMDESK_AGENT_API_KEY}"
      }
    }
  }
}
```

## Triển Khai Miễn Phí Lên Web (Render Free + Neon Free PostgreSQL)

Kiến trúc **Single-Container Same-Origin** (`Dockerfile` + `render.yaml`) gộp React 19 SPA, REST API (`/api/v1/*`) và Realtime WebSocket (`/ws`) vào **1 container duy nhất** trên Render Free (không cần thẻ tín dụng, tự cấp HTTPS) kết hợp với **Neon Free PostgreSQL** (1 GB lưu trữ, hỗ trợ đủ `pgcrypto`, `pg_trgm`, `unaccent`, không hết hạn sau 30 ngày).

### Bước 1 — Tạo Database miễn phí trên Neon
1. Đăng ký tài khoản miễn phí tại `https://neon.tech` (đăng nhập bằng GitHub, không cần thẻ).
2. Tạo Project mới tên `teamdesk-workspace`, chọn **PostgreSQL 16** (hoặc 17) và vùng **AWS Asia Pacific (Singapore — `ap-southeast-1`)**.
3. Copy chuỗi kết nối **Connection String** (ví dụ: `postgresql://neondb_owner:...@ep-xxx-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=require`).

### Bước 2 — Đẩy mã nguồn lên GitHub (gợi ý tên repo cho CV: `teamdesk-workspace`)
```bash
git init -b main
git add .
git commit -m "feat: initial TeamDesk Workspace production release"
git remote add origin https://github.com/<YOUR_GITHUB_USERNAME>/teamdesk-workspace.git
git push -u origin main
```

### Bước 3 — Triển khai 1-click bằng Blueprint trên Render
1. Đăng nhập `https://render.com` bằng GitHub -> chọn **New + -> Blueprint** -> chọn repo `teamdesk-workspace`.
2. Render tự đọc tệp [render.yaml](render.yaml) (vùng **Singapore**, gói **Free**, tự sinh `JWT_SECRET` 256-bit, tự chạy migration `AUTO_MIGRATE=true`) và yêu cầu điền 3 biến bí mật:
   - `DATABASE_URL`: dán chuỗi kết nối Neon ở Bước 1.
   - `BOOTSTRAP_ADMIN_EMAIL`: email tài khoản Admin đầu tiên của bạn.
   - `BOOTSTRAP_ADMIN_PASSWORD`: mật khẩu mạnh (>= 10 ký tự, không dùng mật khẩu mẫu).
3. Bấm **Apply** và chờ build Docker (~3–5 phút). Khi `/health` báo xanh, ứng dụng chạy tại `https://teamdesk-workspace.onrender.com` (hoặc tên dịch vụ bạn chọn).
4. **Vệ sinh bảo mật sau khi đăng nhập lần đầu:** Vào **Render Dashboard -> Environment** và xóa **cả 2 biến** `BOOTSTRAP_ADMIN_EMAIL` và `BOOTSTRAP_ADMIN_PASSWORD` (tài khoản Admin đã lưu an toàn trong Neon; bootstrap cũng tự bỏ qua nếu CSDL đã có người dùng).

> **Lưu ý gói Render Free:** Container tự ngủ đông sau 15 phút không có truy cập và mất ~30–60 giây để khởi động lại ở request đầu tiên. Bạn có thể gắn custom domain miễn phí trong mục **Settings -> Custom Domains** của Render mà không cần đổi cấu hình cookie/CSRF.

## Triển Khai Production Tự Chủ (Docker Compose + TLS + Backup/Restore)

### 1. Chuẩn bị cấu hình Production (`.env`)
Sao chép `.env.example` thành `.env` và cấu hình **tối thiểu** các biến bảo mật bắt buộc (không dùng giá trị mặc định dev):

```env
POSTGRES_USER=teamdesk
POSTGRES_PASSWORD=<STRONG_RANDOM_DB_PASSWORD>
POSTGRES_DB=teamdesk

JWT_SECRET=<STRONG_RANDOM_SECRET_MIN_32_CHARS>
CORS_ORIGIN=https://teamdesk.example.com
TRUST_PROXY=true
COOKIE_SECURE=true
ALLOW_INSECURE_COOKIES=false
ENABLE_OPENAPI=false
LOG_LEVEL=info
DB_POOL_MAX=15

# Cấu hình Caddy TLS (khi dùng --profile tls)
TEAMDESK_DOMAIN=teamdesk.example.com
```

Sinh secret ngẫu nhiên nhanh bằng Node.js:
```bash
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

### 2. Khởi chạy Stack Production
Stack trong `docker-compose.prod.yml` gồm:
- `postgres`: PostgreSQL 16 Alpine nội bộ (không mở port ra host, giới hạn tài nguyên `1g` RAM / `1.0` CPU).
- `migrate`: Container one-shot tự chạy `node apps/api/dist/db/migrate.js` trước khi `api` khởi động.
- `api`: Node 22 Alpine multi-stage, chạy non-root (`USER node`), `read_only` rootfs, `HEALTHCHECK` `/health`.
- `web`: Nginx unprivileged (`nginxinc/nginx-unprivileged:1.27-alpine`, port `8080`, SPA fallback + proxy `/api/`, `/health`, `/ws`).
- `caddy` (tùy chọn với `--profile tls`): Reverse proxy tự động cấp HTTPS (Let's Encrypt cho domain thật hoặc internal TLS cho LAN/localhost) kèm HSTS & WebSocket.

```bash
# Chạy sau reverse proxy sẵn có (web chỉ bind 127.0.0.1:8088)
docker compose -f docker-compose.prod.yml up -d --build

# HOẶC chạy trọn gói có tự động HTTPS bằng Caddy (mở cổng 80/443)
docker compose -f docker-compose.prod.yml --profile tls up -d --build

# Kiểm tra trạng thái healthcheck của các container
docker compose -f docker-compose.prod.yml ps
```

### 3. Sao Lưu & Phục Hồi CSDL (Automated Backup & Verified Restore)
Các script backup dùng `pg_dump -Fc -Z 6`, tự kiểm tra toàn vẹn archive bằng `pg_restore --list` trước khi chốt file và tự dọn bản sao lưu cũ hơn `BACKUP_RETENTION_DAYS` (mặc định **14 ngày**):

```bash
# Linux / macOS — Sao lưu (tạo tệp backups/teamdesk_<db>_<timestamp>.dump)
chmod +x scripts/backup_db.sh scripts/restore_db.sh
./scripts/backup_db.sh

# Lên lịch cron chạy hằng ngày lúc 02:00 UTC:
# 0 2 * * * cd /srv/teamdesk && ./scripts/backup_db.sh >> /var/log/teamdesk-backup.log 2>&1

# Phục hồi có xác nhận tên CSDL & kiểm tra toàn vẹn trước khi ghi đè
./scripts/restore_db.sh backups/teamdesk_teamdesk_20260101T020000Z.dump
```

```powershell
# Windows PowerShell (Task Scheduler / manual)
powershell -ExecutionPolicy Bypass -File scripts/backup_db.ps1
```

## Kiểm Thử & Build Production

```bash
npm run typecheck          # Kiểm tra TypeScript strict toàn monorepo
npm run build              # Build production (packages/shared + apps/api + apps/web)
npm run test               # Chạy toàn bộ unit + integration tests trên PostgreSQL thật (teamdesk_test)
```

### Kiểm Thử E2E An Toàn Trên `teamdesk_test`
Bộ kiểm thử Playwright E2E (`e2e/verify_teamdesk.py`) được khóa cô lập CSDL cứng trong `e2e/e2e_config.py`:
- Tự động nạp `.env` từ thư mục gốc (không ghi đè biến môi trường đã đặt sẵn).
- Chỉ đọc `E2E_DATABASE_URL` hoặc `TEST_DATABASE_URL` (tuyệt đối không fallback sang `DATABASE_URL`).
- Hàm `validate_test_database_url()` từ chối khởi chạy (`RuntimeError`) nếu tên CSDL không chứa `test` (nhằm chặn ô nhiễm dữ liệu `teamdesk` live), trừ khi bật tường minh `ALLOW_LIVE_E2E_DB=true`.

```bash
# 1. Đảm bảo đã build API và migrate + seed đúng DB test (teamdesk_test)
npm run build
DATABASE_URL="$TEST_DATABASE_URL" npm run db:migrate
DATABASE_URL="$TEST_DATABASE_URL" npm run db:seed

# 2. Chạy toàn bộ bộ kiểm thử E2E 4-Tier (1440x900 Desktop & 390x844 Mobile)
python -X utf8 e2e/verify_teamdesk.py
```

```powershell
# Windows PowerShell — chạy E2E trên teamdesk_test
npm run build
$env:DATABASE_URL = "postgresql://teamdesk:teamdesk_dev_pass@127.0.0.1:5433/teamdesk_test"
npm run db:migrate
npm run db:seed
Remove-Item Env:DATABASE_URL
python -X utf8 e2e/verify_teamdesk.py
```
