// 一条命令开启局域网/公网访问；仍可用 HOST、ALLOW_REMOTE、ALLOWED_HOSTS 覆盖。
process.env.HOST = process.env.HOST || '0.0.0.0';
process.env.ALLOW_REMOTE = process.env.ALLOW_REMOTE || '1';
await import('./main.mjs');
