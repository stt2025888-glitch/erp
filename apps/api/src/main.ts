import 'reflect-metadata';
import { createApp } from './app.js';
import { config } from './config.js';

const app = await createApp();
await (config.host ? app.listen(config.port, config.host) : app.listen(config.port));
console.log(`ERP listening on http://localhost:${config.port}`);
