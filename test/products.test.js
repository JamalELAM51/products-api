const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');
const { MongoClient } = require('mongodb');
const { createClient } = require('redis');
const { createApp } = require('../src/app');

test('API produits avec MongoDB et Redis', async t => {
  const mongo = new MongoClient(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017', {
    serverSelectionTimeoutMS: 5000,
  });
  const redis = createClient({
    url: process.env.REDIS_URL || 'redis://127.0.0.1:6379',
    socket: { reconnectStrategy: false },
  });
  const db = mongo.db('test_' + randomUUID());
  const products = db.collection('products');
  const catalog = [{ id: 3, title: 'C' }, { id: 1, title: 'A' }, { id: 2, title: 'B' }];

  t.after(async () => {
    if (redis.isReady) await redis.del(db.databaseName + ':products:version');
    if (redis.isOpen) redis.destroy();
    await mongo.close();
  });
  await mongo.connect();
  await redis.connect();
  const app = await createApp({ db, redis, ttl: 2, loadProducts: async () => catalog });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  async function request(path, method = 'GET', status = 200) {
    const response = await fetch(base + path, { method });
    assert.equal(response.status, status);
    const body = await response.json();
    if (path.startsWith('/products')) {
      assert.ok(Number.isFinite(body.duration) && body.duration >= 0);
    }
    return body;
  }

  try {
    await t.test('import complet et invalidation des pages vides', async () => {
      assert.equal((await request('/products')).total, 0);
      assert.equal((await request('/products')).cache, 'HIT');
      assert.deepEqual(await request('/seed/products', 'POST'), { inserted: 3, existing: 0, total: 3 });
      const data = await request('/products');
      assert.equal(data.cache, 'MISS');
      assert.deepEqual(data.products.map(p => p.id), [1, 2, 3]);
    });

    await t.test('aucun doublon ni écrasement au deuxième import', async () => {
      await products.updateOne({ id: 1 }, { $set: { title: 'Local' } });
      assert.deepEqual(await request('/seed/products'), { inserted: 0, existing: 3, total: 3 });
      assert.equal((await products.findOne({ id: 1 })).title, 'Local');
    });

    await t.test('pagination, source du cache et séparation des URL', async () => {
      const path = '/products?limit=1&skip=1';
      const first = await request(path);
      assert.equal(first.cache, 'MISS');
      assert.deepEqual(first.products, [{ id: 2, title: 'B' }]);
      assert.deepEqual([first.limit, first.skip, first.total], [1, 1, 3]);
      await products.updateOne({ id: 2 }, { $set: { title: 'Modifié' } });
      const hit = await request(path);
      assert.equal(hit.cache, 'HIT');
      assert.deepEqual(hit.products, first.products);
      const other = await request('/products?limit=1&skip=2');
      assert.equal(other.cache, 'MISS');
      assert.equal(other.products[0].id, 3);
      await wait(2100);
      const refreshed = await request(path);
      assert.equal(refreshed.cache, 'MISS');
      assert.equal(refreshed.products[0].title, 'Modifié');
    });

    await t.test('limit=0 et page au-delà du catalogue', async () => {
      assert.equal((await request('/products?limit=0')).products.length, 3);
      assert.deepEqual((await request('/products?skip=10')).products, []);
    });

    await t.test('rejet des paramètres invalides', async () => {
      for (const param of ['limit=-1', 'skip=2.3', 'limit=abc', 'skip=1&skip=2']) {
        await request('/products?' + param, 'GET', 400);
      }
    });
  } finally {
    await db.dropDatabase();
  }
});
