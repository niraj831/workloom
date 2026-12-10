import http from 'node:http';
import { createApp } from './app';
import { openDb } from './db';
import { Hub } from './realtime';

const db = openDb(process.env.DB_FILE ?? 'workloom.db');
const hub = new Hub(db);
const server = http.createServer(createApp(db, hub));
hub.attach(server); // live connections are served on /ws, next to the normal HTTP routes
const port = Number(process.env.PORT ?? 3001);

server.listen(port, () => {
  console.log(`Workloom server listening on http://localhost:${port}`);
});
