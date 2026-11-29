import flagsmith from "../lib/flagsmith";
import SearchBar from "../components/SearchBar";

const HEADLINES = {
  control: "Everything you need, delivered tomorrow.",
  variant_urgency: "Order in the next 2 hours for next-day delivery.",
};

export default function Home() {
  const headline = HEADLINES[flagsmith.getValue("hero_experiment")] ?? HEADLINES.control;

  return (
    <main className="home">
      <h1>{headline}</h1>
      <SearchBar />
    </main>
  );
}
