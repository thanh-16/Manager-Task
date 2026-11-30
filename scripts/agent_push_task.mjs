#!/usr/bin/env node
/**
 * Antigravity -> TeamDesk Agent Push CLI
 * Recommended: export TEAMDESK_AGENT_API_KEY="tdk_..." instead of passing --api-key in shell history.
 * Run `node scripts/agent_push_task.mjs --help` for full usage.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';

const BOOLEAN_FLAGS = new Set(['list-databases', 'help', 'unescape-newlines']);

const VALUE_FLAGS = new Set([
  'url',
  'api-key',
  'database-id',
  'title',
  'status',
  'priority',
  'assignee',
  'due',
  'markdown',
  'markdown-file',
  'idempotency-key'
]);

const USAGE_TEXT = `TeamDesk Agent Push CLI — Đẩy Task & Tài Liệu Markdown vào Kanban Board

CÁCH DÙNG / USAGE:
  node scripts/agent_push_task.mjs --list-databases [--url <api_url>]
  node scripts/agent_push_task.mjs --database-id <uuid> --title "<tiêu đề>" [options]
  node scripts/agent_push_task.mjs --help | -h

BIẾN MÔI TRƯỜNG KHUYẾN NGHỊ / RECOMMENDED ENV VARS:
  TEAMDESK_AGENT_API_KEY   API Key (tdk_...) — ưu tiên dùng biến môi trường thay vì --api-key
                           để tránh lưu lộ khóa bí mật trong lịch sử shell (shell history).
  TEAMDESK_API_URL         URL máy chủ API TeamDesk (mặc định: http://127.0.0.1:4000).

TÙY CHỌN / OPTIONS:
  --help, -h               Hiển thị hướng dẫn sử dụng này và thoát (không cần API key).
  --list-databases         Liệt kê tất cả Task Databases khả dụng trong workspace.
  --url <url>              Ghi đè TEAMDESK_API_URL (ví dụ: https://teamdesk.example.com).
  --api-key <key>          API Key tdk_... (giữ tương thích ngược; khuyến nghị dùng TEAMDESK_AGENT_API_KEY).
  --database-id <uuid>     UUID của Task Database đích (bắt buộc khi tạo task).
  --title <text>           Tiêu đề công việc (bắt buộc khi tạo task).
  --status <key>           Trạng thái: backlog | todo | in_progress | review | done (mặc định: todo).
  --priority <key>         Độ ưu tiên: low | medium | high | urgent (mặc định: medium).
  --assignee <email>       Email thành viên được giao việc (tùy chọn).
  --due <iso-date>         Hạn hoàn thành định dạng YYYY-MM-DD hoặc ISO-8601 (tùy chọn).
  --markdown <text>        Nội dung đặc tả Markdown nguyên bản (giữ nguyên chuỗi literal, không tự phá
                           đường dẫn Windows như C:\\new_folder hay code block).
  --markdown-file <path>   Đọc nội dung đặc tả Markdown nhiều dòng từ tệp UTF-8 (khuyên dùng cho spec dài).
  --unescape-newlines      Chỉ chuyển chuỗi "\\n" thành xuống dòng trong --markdown khi được yêu cầu tường minh.
  --idempotency-key <key>  Ghi đè Idempotency-Key. Nếu bỏ trống, CLI tự sinh khóa xác định (deterministic
                           SHA-256 trên nội dung task, không gắn timestamp) để retry sau timeout không bị trùng task.

VÍ DỤ / EXAMPLES:
  # PowerShell
  $env:TEAMDESK_AGENT_API_KEY = "tdk_YOUR_KEY"
  node scripts/agent_push_task.mjs --list-databases
  node scripts/agent_push_task.mjs --database-id "<UUID>" --title "Fix OAuth" --status todo --priority high --markdown-file spec.md

  # Bash / Zsh
  export TEAMDESK_AGENT_API_KEY="tdk_YOUR_KEY"
  node scripts/agent_push_task.mjs --list-databases
  node scripts/agent_push_task.mjs --database-id "<UUID>" --title "Fix OAuth" --markdown-file spec.md
`;

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '-h') {
      args.help = true;
      continue;
    }

    if (!token.startsWith('--')) {
      throw new Error(`Error: Unknown argument "${token}". Run with --help for usage.`);
    }

    const eqIdx = token.indexOf('=');
    if (eqIdx !== -1) {
      const key = token.slice(2, eqIdx);
      const value = token.slice(eqIdx + 1);
      if (BOOLEAN_FLAGS.has(key)) {
        if (value === 'true' || value === '1') {
          args[key] = true;
        } else if (value === 'false' || value === '0') {
          args[key] = false;
        } else {
          throw new Error(`Error: Invalid boolean value "${value}" for --${key} (expected true or false).`);
        }
      } else if (VALUE_FLAGS.has(key)) {
        args[key] = value;
      } else {
        throw new Error(`Error: Unknown flag --${key}. Run with --help for usage.`);
      }
      continue;
    }

    const key = token.slice(2);
    if (BOOLEAN_FLAGS.has(key)) {
      args[key] = true;
      continue;
    }
    if (!VALUE_FLAGS.has(key)) {
      throw new Error(`Error: Unknown flag --${key}. Run with --help for usage.`);
    }

    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--') || next === '-h') {
      throw new Error(`Error: Missing value for --${key}.`);
    }
    args[key] = next;
    i++;
  }
  return args;
}

async function readJsonResponse(res) {
  const raw = await res.text();
  if (!raw) {
    return { data: null, raw: '' };
  }
  try {
    return { data: JSON.parse(raw), raw };
  } catch {
    return { data: null, raw };
  }
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
    return;
  }

  if (args.help) {
    console.log(USAGE_TEXT);
    process.exitCode = 0;
    return;
  }

  const baseUrl = (
    typeof args.url === 'string' && args.url ? args.url : process.env.TEAMDESK_API_URL || 'http://127.0.0.1:4000'
  ).replace(/\/+$/, '');
  const apiKey =
    (typeof args['api-key'] === 'string' ? args['api-key'] : '') || process.env.TEAMDESK_AGENT_API_KEY || '';

  if (!apiKey) {
    console.error('Error: Set TEAMDESK_AGENT_API_KEY (recommended) or pass --api-key <tdk_...>. Run with --help for usage.');
    process.exitCode = 1;
    return;
  }

  if (args['list-databases']) {
    const res = await fetch(`${baseUrl}/api/v1/agent/databases`, {
      headers: { 'X-API-Key': apiKey },
      signal: AbortSignal.timeout(30_000)
    });
    const { data, raw } = await readJsonResponse(res);
    if (!data) {
      console.error(`Error: Non-JSON response (HTTP ${res.status}):\n${raw}`);
      process.exitCode = 1;
      return;
    }
    console.log(JSON.stringify(data, null, 2));
    process.exitCode = res.ok ? 0 : 1;
    return;
  }

  if (typeof args['database-id'] !== 'string' || !args['database-id'] || typeof args.title !== 'string' || !args.title) {
    console.error('Error: --database-id and --title are required to push a task. Run with --help for usage.');
    process.exitCode = 1;
    return;
  }

  let markdown = typeof args.markdown === 'string' ? args.markdown : '';
  if (args['markdown-file'] !== undefined) {
    if (typeof args['markdown-file'] !== 'string' || !args['markdown-file'].trim()) {
      console.error('Error: --markdown-file requires a valid file path.');
      process.exitCode = 1;
      return;
    }
    try {
      markdown = fs.readFileSync(args['markdown-file'], 'utf8');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`Error: Failed to read --markdown-file "${args['markdown-file']}": ${msg}`);
      process.exitCode = 1;
      return;
    }
  } else if (args['unescape-newlines']) {
    markdown = markdown.replace(/\\n/g, '\n');
  }

  const statusKey = typeof args.status === 'string' && args.status ? args.status : 'todo';
  const priorityKey = typeof args.priority === 'string' && args.priority ? args.priority : 'medium';
  const assignee = typeof args.assignee === 'string' ? args.assignee : '';
  let due = typeof args.due === 'string' ? args.due.trim() : '';
  if (due && /^\d{4}-\d{2}-\d{2}$/.test(due)) {
    const [y, m, d] = due.split('-').map(Number);
    const check = new Date(Date.UTC(y, m - 1, d));
    if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) {
      console.error(`Error: Invalid calendar date for --due "${due}".`);
      process.exitCode = 1;
      return;
    }
    due = `${due}T00:00:00.000Z`;
  }

  const idempotencySeed = [
    args['database-id'],
    args.title,
    statusKey,
    priorityKey,
    assignee,
    due,
    markdown
  ].join('\0');

  const idempotencyKey =
    (typeof args['idempotency-key'] === 'string' && args['idempotency-key']) ||
    `agy-${crypto.createHash('sha256').update(idempotencySeed).digest('hex').slice(0, 32)}`;

  const payload = {
    databaseId: args['database-id'],
    title: args.title,
    statusKey,
    priorityKey,
    ...(assignee ? { assigneeEmail: assignee } : {}),
    ...(due ? { dueDate: due } : {}),
    markdown
  };

  const res = await fetch(`${baseUrl}/api/v1/agent/tasks`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-API-Key': apiKey,
      'Idempotency-Key': idempotencyKey
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(30_000)
  });

  const { data, raw } = await readJsonResponse(res);
  if (!data) {
    console.error(`Error: Non-JSON response (HTTP ${res.status}):\n${raw}`);
    process.exitCode = 1;
    return;
  }
  console.log(JSON.stringify(data, null, 2));
  process.exitCode = res.ok ? 0 : 1;
}

main().catch((err) => {
  console.error('Agent Push CLI failed:', err);
  process.exitCode = 1;
});
