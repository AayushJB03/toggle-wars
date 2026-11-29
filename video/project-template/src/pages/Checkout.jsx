import flagsmith from "../lib/flagsmith";
import { submitOrder } from "../api/orders";
import OnePageCheckout from "../components/OnePageCheckout";
import StepCheckout from "../components/StepCheckout";

export default function Checkout({ cart }) {
  const onSubmit = (details) => submitOrder(cart, details);

  if (flagsmith.hasFeature("new_checkout")) {
    return <OnePageCheckout cart={cart} onSubmit={onSubmit} />;
  }
  return <StepCheckout cart={cart} onSubmit={onSubmit} />;
}
