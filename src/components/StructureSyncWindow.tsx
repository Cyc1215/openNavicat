import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api } from "../api";
import { loadProfiles } from "../connections";
import { useI18n } from "../i18n";
import { applySettings, loadSettings } from "../settings";
import StructureSyncModal from "./StructureSyncModal";

export default function StructureSyncWindow() {
  const [profiles, setProfiles] = useState(loadProfiles);
  const { t } = useI18n();

  useEffect(() => {
    applySettings(loadSettings());
    function refresh() {
      setProfiles(loadProfiles());
      applySettings(loadSettings());
    }
    window.addEventListener("storage", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      window.removeEventListener("storage", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, []);

  useEffect(() => {
    const title = t("app.syncWindowTitle");
    document.title = title;
    void getCurrentWindow().setTitle(title).catch(() => undefined);
  }, [t]);

  return (
    <div className="sync-window-host">
      <StructureSyncModal
        profiles={profiles}
        initialSourceProfileId={null}
        initialSourceDatabase={null}
        onClose={() => void api.closeStructureSyncWindow().catch(() => undefined)}
      />
    </div>
  );
}
