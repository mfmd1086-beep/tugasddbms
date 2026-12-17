const base = 'http://localhost:3000';

(async () => {
  console.log('Mengisi 100 pelanggan...');
  for (let i = 1; i <= 100; i++) {
    const r = await fetch(`${base}/customers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: i,
        name: `User${i}`,
        region: i % 2 === 0 ? 'Sumatera' : 'Jawa',
        balance: 1000,
      }),
    });
    if (!r.ok) console.log(`Customer ${i}:`, await r.text());
  }

  console.log('Mengisi 3 produk referensi...');
  const products = [
    { id: 1, name: 'Laptop', price: 9000000 },
    { id: 2, name: 'Mouse', price: 150000 },
    { id: 3, name: 'Keyboard', price: 400000 },
  ];
  for (const p of products) {
    const r = await fetch(`${base}/products`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(p),
    });
    if (!r.ok) console.log(`Product ${p.id}:`, await r.text());
  }
  console.log('Seed selesai!');
})();
