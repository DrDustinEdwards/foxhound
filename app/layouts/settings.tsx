import { Outlet } from "react-router";
// The CSS every settings page reads, loaded once here for all of them: Capsomer's parts, and the
// tokens and amber family they read (~/site-header.css; the shell loads it too, and this keeps a
// settings page whole under any layout).
import "capsomer/button.css";
import "capsomer/field.css";
import "capsomer/page-head.css";
import "capsomer/panel.css";
import "capsomer/save-bar.css";
import "capsomer/settings-row.css";
import "capsomer/status.css";
import "capsomer/switch.css";
import "~/site-header.css";

// The page column alone: the app shell's left menu is the settings list here. No <main>: the shell owns it (#cap-main).
export default function SettingsLayout() {
  return (
    <div className="fh-settings-main">
      <div className="fh-settings-column">
        <Outlet />
      </div>
    </div>
  );
}
