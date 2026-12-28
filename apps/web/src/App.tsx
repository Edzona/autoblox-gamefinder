export default function App() {
  return (
    <div className="flex min-h-screen flex-col bg-[#0b0f17] text-slate-100">
      <header className="border-b border-slate-800 px-6 py-4">
        <h1 className="text-xl font-semibold tracking-tight">BloxRadar</h1>
        <p className="text-sm text-slate-400">
          Culture-to-Roblox Predictive Opportunity Radar
        </p>
      </header>
      <main className="flex flex-1 items-center justify-center px-6">
        <div
          role="status"
          className="max-w-md rounded-lg border border-dashed border-slate-700 p-8 text-center"
        >
          <p className="text-lg font-medium">No data connected yet</p>
          <p className="mt-2 text-sm text-slate-400">
            This is the Wave 0 scaffold. Ingestion pipelines and dashboards will
            appear here once data sources are connected.
          </p>
        </div>
      </main>
    </div>
  );
}
