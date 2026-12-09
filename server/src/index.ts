import { createApp } from './app';
import { openDb } from './db';

const db = openDb(process.env.DB_FILE ?? 'workloom.db');
const app = createApp(db);
const port = Number(process.env.PORT ?? 3001);

app.listen(port, () => {
  console.log(`Workloom server listening on http://localhost:${port}`);
});
