import { createRoot } from "react-dom/client";
import { initFlags } from "./lib/flagsmith";
import App from "./App";

await initFlags();
createRoot(document.getElementById("root")).render(<App />);
