import { useEffect, useState } from "react";
import { api } from "../api";
import { loadProfiles } from "../connections";
import { applySettings, loadSettings } from "../settings";
import StructureSyncModal from "./StructureSyncModal";

export default function StructureSyncWindow() {
  const [profiles, setProfiles] = useState(loadProfiles);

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
