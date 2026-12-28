import React from "react";
import ReactDOM from "react-dom/client";
import AiChatWindow from "./components/AiChatWindow";
import "./App.css";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <AiChatWindow />
  </React.StrictMode>,
);
