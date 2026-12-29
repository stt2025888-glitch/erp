import pg from 'pg';

const client = new pg.Client({ connectionString: process.env.ADMIN_URL });
await client.connect();
await client.query(`DROP DATABASE IF EXISTS ${process.env.E2E_DATABASE} WITH (FORCE)`);
await client.query(`CREATE DATABASE ${process.env.E2E_DATABASE}`);
await client.end();
