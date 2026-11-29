export default function OnePageCheckout({ cart, onSubmit }) {
  return <form onSubmit={onSubmit}>{cart.items.length} items · pay in one step</form>;
}
