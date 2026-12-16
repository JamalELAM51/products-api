const express = require('express');
const { randomUUID } = require('node:crypto');

async function fetchProducts() {
  const response = await fetch('https://dummyjson.com/products?limit=0', {
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);

  const { products, total } = await response.json();
  if (!Array.isArray(products) || !products.length || products.length !== total ||
      products.some(p => !Number.isSafeInteger(p?.id))) {
    throw new Error('Catalogue incomplet ou invalide');
  }
  return products;
}

function pagination(value, fallback) {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return null;
  const n = Number(value);
  return n <= 2147483647 ? n : null;
}

async function createApp({ db, redis, ttl = 60, loadProducts = fetchProducts }) {
  const app = express();
  app.disable('x-powered-by');
  app.disable('etag');
  const products = db.collection('products');
  await products.createIndex({ id: 1 }, { unique: true });
  const versionKey = `${db.databaseName}:products:version`;

  async function seed(req, res) {
    let catalog;
    try {
      catalog = await loadProducts();
    } catch (error) {
      console.error('DummyJSON :', error.message);
      return res.status(502).json({ error: 'Impossible de charger le catalogue DummyJSON.' });
    }

    const result = await products.bulkWrite(catalog.map(product => ({
      updateOne: {
        filter: { id: product.id },
        update: { $setOnInsert: product },
        upsert: true,
      },
    })), { ordered: false });

    // Les anciennes pages expirent naturellement, même si une lecture était en cours.
    if (result.upsertedCount > 0) await redis.set(versionKey, randomUUID());
    res.set('Cache-Control', 'no-store').json({
      inserted: result.upsertedCount,
      existing: result.matchedCount,
      total: await products.countDocuments(),
    });
  }

  app.post('/seed/products', seed);
  app.get('/seed/products', seed);

  app.get('/products', async (req, res) => {
    const start = performance.now();
    const duration = () => Number((performance.now() - start).toFixed(3));
    res.set('Cache-Control', 'no-store');
    const limit = pagination(req.query.limit, 10);
    const skip = pagination(req.query.skip, 0);
    if (limit === null || skip === null) {
      return res.status(400).json({
        error: 'limit et skip doivent être des entiers de 0 à 2147483647.',
        duration: duration(),
      });
    }

    // La clé distingue les URL complètes, y compris les paramètres de pagination.
    const version = await redis.get(versionKey) ?? 'initial';
    const key = `${versionKey}:${version}:${req.originalUrl}`;
    const cached = await redis.get(key);
    if (cached !== null) {
      return res.json({ ...JSON.parse(cached), cache: 'HIT', duration: duration() });
    }

    const [items, total] = await Promise.all([
      products.find({}, { projection: { _id: 0 } }).sort({ id: 1 }).skip(skip).limit(limit).toArray(),
      products.countDocuments(),
    ]);
    const page = { products: items, total, limit, skip };
    await redis.set(key, JSON.stringify(page), { EX: ttl });
    res.json({ ...page, cache: 'MISS', duration: duration() });
  });

  app.use((error, req, res, next) => {
    console.error(error.message);
    if (res.headersSent) return next(error);
    res.status(503).json({ error: 'MongoDB ou Redis est indisponible.' });
  });
  return app;
}

module.exports = { createApp };
