# API de produits avec Express, MongoDB et Redis

Cette API importe le catalogue de [DummyJSON](https://dummyjson.com/products) dans MongoDB et sert des pages de produits. Redis conserve chaque page pendant 60 secondes par défaut.

## Démarrage local

Prérequis : Node.js 22.14 ou version ultérieure, npm et Docker avec Compose v2. Une connexion Internet est nécessaire pour importer le catalogue.

Depuis la racine du dépôt, lancer les commandes suivantes.

```sh
npm ci
docker compose up -d --wait
npm start
```

Le serveur écoute sur `http://localhost:3000`. Si MongoDB et Redis sont déjà installés, la commande Docker est facultative. Pour personnaliser les connexions, copier `.env.example` dans `.env` avant de lancer le serveur.

## Vérifier l'import et le cache

Exécuter ces commandes dans un deuxième terminal.

```sh
curl -X POST http://localhost:3000/seed/products
curl -X POST http://localhost:3000/seed/products
curl "http://localhost:3000/products?limit=2&skip=10"
curl "http://localhost:3000/products?limit=2&skip=10"
```

### POST /seed/products

L'import lit [le catalogue complet](https://dummyjson.com/products?limit=0) en une requête. Un index unique sur `id` et une écriture MongoDB avec `upsert` et `$setOnInsert` empêchent les doublons et préservent les produits déjà enregistrés. La même route accepte aussi GET pour un essai depuis le navigateur. Préférer POST puisqu'elle écrit en base.

Sur une base vide, lors de la vérification du projet, les deux appels ont donné les résultats suivants. Le nombre de produits dépend du catalogue en ligne.

```json
{ "inserted": 194, "existing": 0, "total": 194 }
```

```json
{ "inserted": 0, "existing": 194, "total": 194 }
```

### GET /products

Les produits sont triés par `id` croissant. Le champ interne MongoDB `_id` est exclu.

| Paramètre | Défaut | Rôle |
| --- | ---: | --- |
| `limit` | 10 | Nombre maximal de produits à retourner. La valeur 0 renvoie tous les produits après le décalage. |
| `skip` | 0 | Nombre de produits ignorés au début du résultat. |

Les deux paramètres doivent être des entiers entre 0 et 2 147 483 647. Une page au-delà du catalogue retourne une liste vide. Par exemple, si le catalogue compte 194 produits, `GET /products?limit=2&skip=194` peut retourner cette réponse.

```json
{
  "products": [],
  "total": 194,
  "limit": 2,
  "skip": 194,
  "cache": "MISS",
  "duration": 4.213
}
```

- `total` compte tous les produits de MongoDB avant pagination.
- `MISS` indique une lecture MongoDB suivie d'une mise en cache de la page.
- `HIT` indique que Redis a fourni la page sans lecture MongoDB.
- `duration` indique le temps de traitement en millisecondes, mesuré côté serveur à chaque appel avant l'envoi du JSON. Il ne comprend pas le transport réseau.

La clé Redis comprend la base, une version du catalogue et l'URL complète avec ses paramètres. Modifier `skip`, `limit` ou l'ordre des paramètres crée une clé distincte. Un import qui ajoute des produits change la version. Les anciennes pages deviennent inaccessibles et expirent sans affecter les autres clés Redis. Seules les données de la page sont mises en cache. La durée et l'origine de la réponse sont recalculées à chaque requête.

## Configuration

| Variable | Valeur par défaut |
| --- | --- |
| `PORT` | `3000` |
| `MONGODB_URI` | `mongodb://127.0.0.1:27017` |
| `MONGODB_DB` | `products_api` |
| `REDIS_URL` | `redis://127.0.0.1:6379` |
| `CACHE_TTL` | `60` secondes |

L'API renvoie HTTP 400 pour une pagination invalide, 502 si DummyJSON ne fournit pas le catalogue complet et 503 en cas d'erreur d'accès à MongoDB ou Redis.

## Tests d'intégration

Une fois les deux services démarrés, lancer `npm test`. Les tests utilisent une base MongoDB temporaire et des clés Redis isolées. Un petit catalogue local remplace l'appel externe pour vérifier l'import, la conservation des modifications locales, la pagination, l'invalidation, l'expiration et les erreurs de saisie.

Pour arrêter l'API, utiliser Ctrl+C. La commande `docker compose down` arrête les services et conserve le volume MongoDB.
