import flagsmith from "../lib/flagsmith";

export default function SearchBar() {
  const mode = flagsmith.hasFeature("beta_search") ? "semantic" : "keyword";

  return <input className="search" type="search" placeholder={`Search (${mode})`} />;
}
