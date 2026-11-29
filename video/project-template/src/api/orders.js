export async function submitOrder(cart, details) {
  const res = await fetch("/api/orders", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ items: cart.items, ...details }),
  });
  if (!res.ok) throw new Error(`Order failed: ${res.status}`);
  return res.json();
}
