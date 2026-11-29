export default function StepCheckout({ cart, onSubmit }) {
  return <form onSubmit={onSubmit}>Step 1 of 3 · {cart.items.length} items</form>;
}
