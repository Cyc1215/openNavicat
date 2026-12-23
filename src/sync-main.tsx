import React from "react";
import ReactDOM from "react-dom/client";
import StructureSyncWindow from "./components/StructureSyncWindow";
import "./App.css";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <StructureSyncWindow />
  </React.StrictMode>,
);
