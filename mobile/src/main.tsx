import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./App";
import "./styles.css";
import "./ripple";

async function start() {
  let Start = App;
  // The web app starts with signing in to a server.
  if (import.meta.env.MODE === "web") Start = (await import("./web/Gate")).Gate;
  // `npm run dev:mock` runs the interface in a browser without the Rust side.
  else if (import.meta.env.VITE_MOCK === "1") (await import("./mock")).installMock();
  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <Start />
    </React.StrictMode>,
  );
}
void start();
