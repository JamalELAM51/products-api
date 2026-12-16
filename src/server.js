const { MongoClient } = require('mongodb');
const { createClient } = require('redis');
const { createApp } = require('./app');

const port = Number(process.env.PORT || 3000);
const ttl = Number(process.env.CACHE_TTL || 60);
const mongo = new MongoClient(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017', {
  serverSelectionTimeoutMS: 5000,
});
const redis = createClient({
  url: process.env.REDIS_URL || 'redis://127.0.0.1:6379',
  disableOfflineQueue: true,
});
redis.on('error', err => console.error('Redis :', err.message));

async function close() {
  if (redis.isOpen) redis.destroy();
  await mongo.close();
}

async function start() {
  if (!Number.isSafeInteger(ttl) || ttl <= 0) throw new Error('CACHE_TTL doit être un entier positif.');
  await mongo.connect();
  await redis.connect();
  const db = mongo.db(process.env.MONGODB_DB || 'products_api');
  const app = await createApp({ db, redis, ttl });
  const server = app.listen(port, error => {
    if (error) {
      console.error(error.message);
      process.exitCode = 1;
      return close();
    }
    console.log(`API disponible sur http://localhost:${port}`);
  });
  const stop = () => server.close(close);
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

start().catch(async error => {
  console.error(error.message);
  process.exitCode = 1;
  await close();
});
