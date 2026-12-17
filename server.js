const express = require('express');
const { Pool } = require('pg');
const crypto = require('crypto');

const app = express();
app.use(express.json());
app.use(express.static('public'));

// Konfigurasi shard dinamis (1, 2, atau 3 shard) untuk keperluan benchmark
const ALL_PORTS = [5433, 5434, 5435];
const NUM_SHARDS = Math.min(Math.max(Number(process.env.NUM_SHARDS || 3), 1), 3);
const ACTIVE_PORTS = ALL_PORTS.slice(0, NUM_SHARDS);

const shards = ACTIVE_PORTS.map((port) => new Pool({
  host: 'localhost',
  port,
  user: 'postgres',
  password: 'secret',
  database: 'shop',
  connectionTimeoutMillis: 2000,
}));

// Fungsi hash MD5 untuk menentukan shard
function getShardIndex(key) {
  const hash = crypto.createHash('md5').update(String(key)).digest('hex').slice(0, 8);
  return parseInt(hash, 16) % shards.length;
}

const h = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch((err) => {
  console.error(err.message);
  res.status(500).json({ error: err.message });
});

// Helper Two-Phase Commit (2PC)
async function twoPhaseCommit(shardIndices, taskFn) {
  const uniqueShards = [...new Set(shardIndices)];
  const txId = `tx_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const clients = [];
  const gids = [];
  const DELAY = Number(process.env.COMMIT_DELAY || 0);

  try {
    // 1. Fase BEGIN & Eksekusi Lokal + PREPARE TRANSACTION
    for (const idx of uniqueShards) {
      const client = await shards[idx].connect();
      const gid = `${txId}_s${idx}`;
      clients.push({ idx, client, gid });
      await client.query('BEGIN');
      await taskFn(idx, client);
      await client.query(`PREPARE TRANSACTION '${gid}'`);
      gids.push({ client, gid });
    }

    // Simulasi crash koordinator (in-doubt) jika COMMIT_DELAY > 0
    if (DELAY > 0) {
      console.log(`[2PC] Prepared ${txId}. Menunggu ${DELAY}ms sebelum COMMIT...`);
      await new Promise((r) => setTimeout(r, DELAY));
    }

    // 2. Fase COMMIT PREPARED
    for (const { client, gid } of gids) {
      await client.query(`COMMIT PREPARED '${gid}'`);
    }
    return { txId, status: 'COMMITTED' };
  } catch (err) {
    // Rollback transaksi yang masih in-flight atau sudah prepared
    for (const { client, gid } of clients) {
      try {
        const prepared = gids.some((g) => g.gid === gid);
        if (prepared) {
          await client.query(`ROLLBACK PREPARED '${gid}'`);
        } else {
          await client.query('ROLLBACK');
        }
      } catch (rbErr) {
        console.error(`[2PC Rollback Error] ${gid}:`, rbErr.message);
      }
    }
    throw err;
  } finally {
    for (const { client } of clients) {
      client.release();
    }
  }
}

// ==========================================
// 1. ENDPOINT PELANGGAN & STATISTIK (SHARDED)
// ==========================================
app.post('/customers', h(async (req, res) => {
  const { id, name, region, balance = 1000 } = req.body;
  const idx = getShardIndex(id);
  const client = await shards[idx].connect();
  try {
    await client.query('BEGIN');
    await client.query('INSERT INTO customers (id, name, region) VALUES ($1, $2, $3)', [id, name, region]);
    await client.query('INSERT INTO accounts (customer_id, balance) VALUES ($1, $2)', [id, balance]);
    await client.query('COMMIT');
    res.status(201).json({ id, name, region, balance, shard: idx });
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}));

// Single-Shard Query
app.get('/customers/:id', h(async (req, res) => {
  const id = Number(req.params.id);
  const idx = getShardIndex(id);
  const r = await shards[idx].query(
    'SELECT c.*, a.balance FROM customers c JOIN accounts a ON a.customer_id = c.id WHERE c.id = $1',
    [id]
  );
  if (r.rows.length === 0) return res.status(404).json({ error: 'Customer tidak ditemukan' });
  res.json({ ...r.rows[0], shard: idx });
}));

// Scatter-Gather Query
app.get('/customers', h(async (req, res) => {
  const results = await Promise.all(
    shards.map((db, idx) =>
      db.query('SELECT c.*, a.balance FROM customers c JOIN accounts a ON a.customer_id = c.id')
        .then((r) => r.rows.map((row) => ({ ...row, shard: idx })))
    )
  );
  res.json(results.flat().sort((a, b) => a.id - b.id));
}));

// Agregasi Lintas Shard (Map-Reduce)
app.get('/total-balance', h(async (req, res) => {
  // Fase Map
  const parts = await Promise.all(
    shards.map((db) => db.query('SELECT COALESCE(SUM(balance), 0) AS s FROM accounts'))
  );
  // Fase Reduce
  const perShard = parts.map((r) => Number(r.rows[0].s));
  res.json({ total: perShard.reduce((a, b) => a + b, 0), per_shard: perShard });
}));

app.get('/stats', h(async (req, res) => {
  const counts = await Promise.all(
    shards.map((db) => db.query('SELECT COUNT(*)::int AS c FROM customers').then((r) => r.rows[0].c))
  );
  const distribution = {};
  counts.forEach((c, i) => { distribution[`shard_${i}`] = c; });
  res.json({ num_shards: shards.length, total_customers: counts.reduce((a, b) => a + b, 0), distribution });
}));

// ==========================================
// 2. ENDPOINT PRODUK (FULL REPLICATION + 2PC WRITE + FAILOVER READ)
// ==========================================
app.post('/products', h(async (req, res) => {
  const { id, name, price } = req.body;
  const allIndices = shards.map((_, i) => i);
  const result = await twoPhaseCommit(allIndices, async (_idx, client) => {
    await client.query('INSERT INTO products (id, name, price) VALUES ($1, $2, $3)', [id, name, price]);
  });
  res.status(201).json({ id, name, price, ...result });
}));

// Baca dari replika acak dengan automatic failover
app.get('/products', h(async (req, res) => {
  const order = [...shards.keys()].sort(() => Math.random() - 0.5);
  for (const i of order) {
    try {
      const r = await shards[i].query('SELECT * FROM products ORDER BY id');
      return res.json(r.rows);
    } catch (_e) {
      // Coba replika berikutnya jika shard sedang mati
    }
  }
  res.status(503).json({ error: 'Semua replika tidak tersedia' });
}));

// ==========================================
// 3. TRANSAKSI LINTAS SHARD (2PC TRANSFER)
// ==========================================
app.post('/transfer', h(async (req, res) => {
  const { from, to, amount } = req.body;
  if (!amount || amount <= 0) return res.status(400).json({ error: 'Amount harus > 0' });

  const sFrom = getShardIndex(from);
  const sTo = getShardIndex(to);

  const result = await twoPhaseCommit([sFrom, sTo], async (idx, client) => {
    if (idx === sFrom) {
      const dec = await client.query(
        'UPDATE accounts SET balance = balance - $1 WHERE customer_id = $2 AND balance >= $1 RETURNING balance',
        [amount, from]
      );
      if (dec.rowCount === 0) throw new Error(`Saldo tidak cukup atau akun pengirim (${from}) tidak ditemukan`);
    }
    if (idx === sTo) {
      const inc = await client.query(
        'UPDATE accounts SET balance = balance + $1 WHERE customer_id = $2 RETURNING balance',
        [amount, to]
      );
      if (inc.rowCount === 0) throw new Error(`Akun penerima (${to}) tidak ditemukan`);
    }
  });

  res.json({ from, to, amount, shards_involved: [sFrom, sTo], ...result });
}));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`DDBMS Server aktif di http://localhost:${PORT} (${shards.length} shard)`));