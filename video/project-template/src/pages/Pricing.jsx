import flagsmith from "../lib/flagsmith";

export default function Pricing() {
  const cycle = flagsmith.getValue("pricing_variant") ?? "monthly";

  return (
    <section className="pricing">
      <h2>Plans</h2>
      <p>Showing {cycle} prices first.</p>
    </section>
  );
}
