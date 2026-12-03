import PluginRegistry from "./PluginRegistry";

export default function PluginsScreen() {
  return (
    <div data-screen="plugins" className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-3xl">
        <PluginRegistry />
      </div>
    </div>
  );
}
