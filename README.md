# Proyek Akhir DDBMS: ShopDist (3 Shard PostgreSQL)

## Cara Menjalankan
1. Instal dependensi:
   ```bash
   npm install
   ```
2. Jalankan 3 shard PostgreSQL dengan Docker Compose:
   ```bash
   docker compose up -d
   docker compose ps
   ```
3. Jalankan server (gunakan `NUM_SHARDS=1`, `2`, atau `3` untuk pengujian benchmark):
   ```bash
   NUM_SHARDS=3 node server.js
   ```
4. Isi data awal (di terminal lain):
   ```bash
   node seed.js
   ```
5. Uji endpoint dasar:
   - `GET http://localhost:3000/stats`
   - `GET http://localhost:3000/total-balance`
   - `GET http://localhost:3000/customers/7`
   - `GET http://localhost:3000/customers`
   - `GET http://localhost:3000/products`

## Pengujian Kegagalan Node
```bash
docker compose stop shard2
# Uji GET /products (failover), POST /products (gagal), POST /transfer (gagal), GET /customers (gagal)
docker compose start shard2
```

## Benchmark Autocannon
```bash
npx autocannon -c 20 -d 15 http://localhost:3000/customers/7
npx autocannon -c 20 -d 15 http://localhost:3000/customers
npx autocannon -c 20 -d 15 http://localhost:3000/products
```
