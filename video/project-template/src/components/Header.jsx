import flagsmith from "../lib/flagsmith";

export default function Header() {
  const theme = flagsmith.hasFeature("dark_mode") ? "dark" : "light";

  return (
    <header className={`header header--${theme}`}>
      <a href="/">Acme Shop</a>
      <nav><a href="/pricing">Pricing</a> <a href="/checkout">Cart</a></nav>
    </header>
  );
}
