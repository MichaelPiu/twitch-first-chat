document.getElementById('form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = document.getElementById('err');
  err.textContent = '';
  try {
    const r = await fetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: document.getElementById('pwd').value }),
    });
    if (r.ok) return location.reload();
    err.textContent = (await r.json().catch(() => ({}))).error || 'Accesso non riuscito';
  } catch {
    err.textContent = 'Server non raggiungibile';
  }
});
