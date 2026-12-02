import { createRoot } from "react-dom/client";
import { App, SESSION_EXPIRED } from "./App.tsx";
import { createApi } from "./api.ts";
import { applySavedTheme } from "./theme.ts";
import "./styles.css";

applySavedTheme(); // the saved light/dark choice, before the first paint

// Not wrapped in StrictMode: one-time tokens (email verification) must not be sent twice by a dev double-effect.
const api = createApi({ onUnauthorized: () => dispatchEvent(new Event(SESSION_EXPIRED)) });
createRoot(document.getElementById("root")!).render(<App api={api} />);
